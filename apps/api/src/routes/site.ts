import { createHash } from 'node:crypto';
import type { FastifyPluginAsync } from 'fastify';
import { z } from 'zod';
import type { AppDeps } from '../server.js';
import type { Db } from '../lib/db.js';
import { audit } from '../lib/audit.js';
import { extractJsonObject } from '../lib/json.js';
import { runSingleRequest } from '../ai/single.js';
import { crawlSite } from '../site/crawl.js';
import { SEO_SYSTEM, applyMetaChanges, auditSite, seoPrompt, visibleText, type PageAudit } from '../site/seo.js';
import { buildZip } from '../site/zip.js';

const sha = (b: Buffer) => createHash('sha256').update(b).digest('hex');
const isHtml = (path: string, type: string) => /\.html?$/i.test(path) || /text\/html/i.test(type);

interface FileRow { path: string; sha256: string; content_type: string; size: number }

async function saveSnapshot(db: Db, meta: { kind: 'crawl' | 'edit'; baseUrl: string; parentId?: string | null; note?: string; userId: string; warnings?: string[]; broken?: unknown[] },
  files: { path: string; contentType: string; content?: Buffer; sha256?: string }[]): Promise<string> {
  const client = await db.connect();
  try {
    await client.query('BEGIN');
    let bytes = 0;
    const rows: { path: string; sha: string; type: string }[] = [];
    for (const f of files) {
      let hash = f.sha256;
      if (f.content) {
        hash = sha(f.content);
        await client.query('INSERT INTO site_blobs (sha256, content, size) VALUES ($1, $2, $3) ON CONFLICT (sha256) DO NOTHING', [hash, f.content, f.content.length]);
        bytes += f.content.length;
      }
      rows.push({ path: f.path, sha: hash!, type: f.contentType });
    }
    if (files.some((f) => !f.content)) {
      const { rows: sizes } = await client.query<{ s: string }>('SELECT coalesce(sum(size), 0) AS s FROM site_blobs WHERE sha256 = ANY($1)', [rows.filter((r, i) => !files[i]!.content).map((r) => r.sha)]);
      bytes += Number(sizes[0]!.s);
    }
    const { rows: snap } = await client.query<{ id: string }>(
      `INSERT INTO site_snapshots (kind, base_url, parent_id, note, files, bytes, warnings, broken, created_by)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9) RETURNING id`,
      [meta.kind, meta.baseUrl, meta.parentId ?? null, meta.note ?? '', rows.length, bytes, JSON.stringify(meta.warnings ?? []), JSON.stringify(meta.broken ?? []), meta.userId],
    );
    const id = snap[0]!.id;
    for (const r of rows) {
      await client.query('INSERT INTO site_snapshot_files (snapshot_id, path, sha256, content_type) VALUES ($1, $2, $3, $4)', [id, r.path, r.sha, r.type]);
    }
    await client.query('COMMIT');
    return id;
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
}

async function loadFiles(db: Db, snapshotId: string): Promise<FileRow[]> {
  return (await db.query<FileRow>(
    `SELECT f.path, f.sha256, f.content_type, b.size FROM site_snapshot_files f JOIN site_blobs b ON b.sha256 = f.sha256
      WHERE f.snapshot_id = $1 ORDER BY f.path`, [snapshotId])).rows;
}

async function loadContent(db: Db, snapshotId: string, paths: string[]): Promise<Map<string, Buffer>> {
  const { rows } = await db.query<{ path: string; content: Buffer }>(
    `SELECT f.path, b.content FROM site_snapshot_files f JOIN site_blobs b ON b.sha256 = f.sha256 WHERE f.snapshot_id = $1 AND f.path = ANY($2)`,
    [snapshotId, paths]);
  return new Map(rows.map((r) => [r.path, r.content]));
}

async function computeAudit(db: Db, snapshotId: string, broken: { url: string; status: number | string; from: string[] }[]) {
  const files = await loadFiles(db, snapshotId);
  const htmlPaths = files.filter((f) => isHtml(f.path, f.content_type)).map((f) => f.path);
  const content = await loadContent(db, snapshotId, htmlPaths);
  const all = new Set(files.map((f) => f.path));
  return auditSite(htmlPaths.map((p) => ({ path: p, html: content.get(p)!.toString('utf8') })), (p) => all.has(p), broken);
}

const idParam = z.object({ id: z.string().uuid() });

export const siteRoutes = (deps: AppDeps): FastifyPluginAsync => async (app) => {
  const { db, providers, config } = deps;
  const fetchFn = deps.fetchFn ?? fetch;
  const manage = app.requirePermission('site.manage');
  const approve = app.requirePermission('site.approve');
  let crawling = false;

  const loadSnapshot = async (id: string) => (await db.query(
    `SELECT s.*, u.name AS created_by_name, (SELECT count(*)::int FROM site_changes c WHERE c.snapshot_id = s.id AND c.status = 'approved') AS approved_changes
       FROM site_snapshots s LEFT JOIN users u ON u.id = s.created_by WHERE s.id = $1`, [id])).rows[0];

  app.get('/', { preHandler: manage }, async () => {
    const { rows } = await db.query(
      `SELECT s.id, s.kind, s.base_url, s.parent_id, s.note, s.files, s.bytes, s.created_at, s.exported_at, u.name AS created_by_name,
              (SELECT count(*)::int FROM site_changes c WHERE c.snapshot_id = s.id AND c.status IN ('proposed', 'approved')) AS open_changes
         FROM site_snapshots s LEFT JOIN users u ON u.id = s.created_by ORDER BY s.created_at DESC LIMIT 50`);
    return { siteUrl: config.SITE_URL, snapshots: rows };
  });

  /** Copia o site publicado agora (somente leitura de páginas públicas). */
  app.post('/snapshots', { preHandler: manage }, async (req, reply) => {
    if (crawling) return reply.code(409).send({ error: 'Já há uma cópia do site em andamento. Aguarde terminar.' });
    crawling = true;
    const me = req.currentUser!;
    try {
      const result = await crawlSite(config.SITE_URL, fetchFn);
      const id = await saveSnapshot(db, { kind: 'crawl', baseUrl: config.SITE_URL, note: 'Cópia do site publicado', userId: me.id, warnings: result.warnings, broken: result.broken }, result.files);
      await audit(db, { userId: me.id, action: 'site.snapshot_created', entity: 'site_snapshot', entityId: id, ip: req.ip, details: { kind: 'crawl', files: result.files.length, broken: result.broken.length } });
      return reply.code(201).send({ snapshot: await loadSnapshot(id) });
    } catch (err) {
      return reply.code(502).send({ error: `Não foi possível copiar o site: ${(err as Error).message}` });
    } finally {
      crawling = false;
    }
  });

  app.get('/snapshots/:id', { preHandler: manage }, async (req, reply) => {
    const { id } = idParam.parse(req.params);
    const snapshot = await loadSnapshot(id);
    if (!snapshot) return reply.code(404).send({ error: 'Versão do site não encontrada.' });
    const files = await loadFiles(db, id);
    const seo = await computeAudit(db, id, snapshot.broken);
    const { rows: changes } = await db.query(
      `SELECT c.*, u.name AS created_by_name, r.name AS reviewed_by_name FROM site_changes c
         LEFT JOIN users u ON u.id = c.created_by LEFT JOIN users r ON r.id = c.reviewed_by
        WHERE c.snapshot_id = $1 ORDER BY c.created_at DESC`, [id]);
    return { snapshot, files: files.map((f) => ({ path: f.path, type: f.content_type, size: f.size })), audit: seo, changes };
  });

  /** Código de um arquivo como TEXTO (nunca executado no painel). */
  app.get('/snapshots/:id/source', { preHandler: manage }, async (req, reply) => {
    const { id } = idParam.parse(req.params);
    const { path } = z.object({ path: z.string().min(1).max(500) }).parse(req.query);
    const content = (await loadContent(db, id, [path])).get(path);
    if (!content) return reply.code(404).send({ error: 'Arquivo não encontrado nesta versão.' });
    reply.header('Content-Type', 'text/plain; charset=utf-8').header('X-Content-Type-Options', 'nosniff').header('Content-Security-Policy', "default-src 'none'");
    return content.toString('utf8');
  });

  /** A IA propõe título e meta descrição para as páginas escolhidas. Nada entra no site sem aprovação. */
  app.post('/snapshots/:id/suggest', { preHandler: [manage, app.requirePermission('ai.use')] }, async (req, reply) => {
    const { id } = idParam.parse(req.params);
    const body = z.object({ paths: z.array(z.string().min(1).max(500)).min(1, 'Escolha pelo menos uma página.').max(10, 'No máximo 10 páginas por vez.'), provider: z.string() }).parse(req.body);
    const me = req.currentUser!;
    const snapshot = await loadSnapshot(id);
    if (!snapshot) return reply.code(404).send({ error: 'Versão do site não encontrada.' });
    const provider = providers.get(body.provider);
    if (!provider?.isConfigured()) return reply.code(400).send({ error: 'A IA escolhida não está configurada.' });
    const content = await loadContent(db, id, body.paths);
    const results: { path: string; ok: boolean; message: string }[] = [];
    for (const path of body.paths) {
      const buf = content.get(path);
      if (!buf || !isHtml(path, 'text/html')) { results.push({ path, ok: false, message: 'Não é uma página HTML desta versão.' }); continue; }
      const html = buf.toString('utf8');
      const page: PageAudit = auditSite([{ path, html }], () => true, []).pages[0]!;
      const r = await runSingleRequest(db, provider, { userId: me.id, title: `SEO: ${page.url}`, system: SEO_SYSTEM, prompt: seoPrompt(page, visibleText(html)), maxOutputTokens: 800 });
      if (r.status === 'failed' || !r.text) { results.push({ path, ok: false, message: r.error ?? 'A IA não respondeu.' }); continue; }
      const data = extractJsonObject(r.text) as { title?: unknown; description?: unknown; reason?: unknown } | null;
      const title = typeof data?.title === 'string' ? data.title.trim().replace(/\s+/g, ' ') : '';
      const description = typeof data?.description === 'string' ? data.description.trim().replace(/\s+/g, ' ') : '';
      const reason = typeof data?.reason === 'string' ? data.reason.trim().slice(0, 500) : '';
      const made: string[] = [];
      const propose = async (field: 'title' | 'description', value: string, current: string, min: number, max: number) => {
        if (!value) return;
        if (value.length < min || value.length > max) { made.push(`${field === 'title' ? 'título descartado' : 'descrição descartada'} (${value.length} caracteres, fora de ${min}–${max})`); return; }
        if (value === current) return;
        await db.query(`UPDATE site_changes SET status = 'rejected', review_note = 'Substituída por uma sugestão mais nova.', reviewed_at = now()
                         WHERE snapshot_id = $1 AND path = $2 AND field = $3 AND status = 'proposed'`, [id, path, field]);
        await db.query(`INSERT INTO site_changes (snapshot_id, path, field, before_value, after_value, reason, ai_request_id, created_by) VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
          [id, path, field, current, value, reason, r.requestId, me.id]);
        made.push(field === 'title' ? 'título proposto' : 'descrição proposta');
      };
      await propose('title', title, page.title, 10, 70);
      await propose('description', description, page.description, 50, 170);
      results.push({ path, ok: made.some((m) => m.includes('propost')), message: made.length ? made.join('; ') : 'A IA não trouxe sugestão diferente da atual.' });
    }
    await audit(db, { userId: me.id, action: 'site.seo_suggested', entity: 'site_snapshot', entityId: id, ip: req.ip, details: { pages: body.paths.length, provider: provider.id } });
    return { results };
  });

  /** Alteração manual (título ou descrição) — também passa por aprovação. */
  app.post('/changes', { preHandler: manage }, async (req, reply) => {
    const body = z.object({ snapshot_id: z.string().uuid(), path: z.string().min(1).max(500), field: z.enum(['title', 'description']), value: z.string().trim().min(5).max(300), reason: z.string().trim().max(500).default('') }).parse(req.body);
    const content = (await loadContent(db, body.snapshot_id, [body.path])).get(body.path);
    if (!content) return reply.code(404).send({ error: 'Página não encontrada nesta versão.' });
    const page = auditSite([{ path: body.path, html: content.toString('utf8') }], () => true, []).pages[0]!;
    const before = body.field === 'title' ? page.title : page.description;
    await db.query(`UPDATE site_changes SET status = 'rejected', review_note = 'Substituída por uma proposta mais nova.', reviewed_at = now()
                     WHERE snapshot_id = $1 AND path = $2 AND field = $3 AND status = 'proposed'`, [body.snapshot_id, body.path, body.field]);
    const { rows } = await db.query(`INSERT INTO site_changes (snapshot_id, path, field, before_value, after_value, reason, created_by) VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING id`,
      [body.snapshot_id, body.path, body.field, before, body.value, body.reason, req.currentUser!.id]);
    await audit(db, { userId: req.currentUser!.id, action: 'site.change_proposed', entity: 'site_change', entityId: rows[0]!.id, ip: req.ip, details: { path: body.path, field: body.field } });
    return reply.code(201).send({ id: rows[0]!.id });
  });

  app.post('/changes/:id/review', { preHandler: approve }, async (req, reply) => {
    const { id } = idParam.parse(req.params);
    const body = z.object({ action: z.enum(['approve', 'reject']), note: z.string().trim().max(500).default('') }).parse(req.body);
    const me = req.currentUser!;
    const change = (await db.query('SELECT * FROM site_changes WHERE id = $1', [id])).rows[0];
    if (!change) return reply.code(404).send({ error: 'Alteração não encontrada.' });
    if (change.status !== 'proposed' && !(change.status === 'approved' && body.action === 'reject')) {
      return reply.code(409).send({ error: 'Esta alteração já foi decidida.' });
    }
    if (body.action === 'approve' && change.created_by === me.id && !me.isSuperadmin) {
      return reply.code(403).send({ error: 'Quem propôs a alteração não pode aprovar a própria proposta.' });
    }
    if (body.action === 'reject' && !body.note) return reply.code(400).send({ error: 'Explique o motivo da recusa.' });
    const status = body.action === 'approve' ? 'approved' : 'rejected';
    await db.query('UPDATE site_changes SET status = $2, reviewed_by = $3, reviewed_at = now(), review_note = $4 WHERE id = $1', [id, status, me.id, body.note]);
    await audit(db, { userId: me.id, action: `site.change_${status}`, entity: 'site_change', entityId: id, ip: req.ip, details: { path: change.path, field: change.field, after: change.after_value } });
    return { ok: true };
  });

  /** Gera uma NOVA versão do site com as alterações aprovadas (a versão de origem fica intacta). */
  app.post('/snapshots/:id/apply', { preHandler: approve }, async (req, reply) => {
    const { id } = idParam.parse(req.params);
    const me = req.currentUser!;
    const snapshot = await loadSnapshot(id);
    if (!snapshot) return reply.code(404).send({ error: 'Versão do site não encontrada.' });
    const { rows: changes } = await db.query(`SELECT * FROM site_changes WHERE snapshot_id = $1 AND status = 'approved' ORDER BY created_at`, [id]);
    if (changes.length === 0) return reply.code(400).send({ error: 'Não há alterações aprovadas nesta versão.' });
    const files = await loadFiles(db, id);
    const byPath = new Map<string, { title?: string; description?: string }>();
    for (const c of changes) byPath.set(c.path, { ...(byPath.get(c.path) ?? {}), [c.field]: c.after_value });
    const content = await loadContent(db, id, [...byPath.keys()]);
    const out: { path: string; contentType: string; content?: Buffer; sha256?: string }[] = [];
    try {
      for (const f of files) {
        const edit = byPath.get(f.path);
        if (edit) out.push({ path: f.path, contentType: f.content_type, content: Buffer.from(applyMetaChanges(content.get(f.path)!.toString('utf8'), edit), 'utf8') });
        else out.push({ path: f.path, contentType: f.content_type, sha256: f.sha256 });
      }
    } catch (err) {
      return reply.code(422).send({ error: (err as Error).message });
    }
    const newId = await saveSnapshot(db, {
      kind: 'edit', baseUrl: snapshot.base_url, parentId: id, userId: me.id, broken: snapshot.broken, warnings: snapshot.warnings,
      note: `${changes.length} alteração(ões) aprovada(s) aplicada(s) em ${byPath.size} página(s)`,
    }, out);
    await db.query(`UPDATE site_changes SET status = 'applied', applied_snapshot_id = $2 WHERE id = ANY($1)`, [changes.map((c) => c.id), newId]);
    await audit(db, { userId: me.id, action: 'site.snapshot_created', entity: 'site_snapshot', entityId: newId, ip: req.ip, details: { kind: 'edit', from: id, changes: changes.length } });
    return reply.code(201).send({ snapshot: await loadSnapshot(newId) });
  });

  /** Pacote .zip da versão, pronto para "Criar implantação" no Cloudflare Pages. */
  app.get('/snapshots/:id/export', { preHandler: manage }, async (req, reply) => {
    const { id } = idParam.parse(req.params);
    const snapshot = await loadSnapshot(id);
    if (!snapshot) return reply.code(404).send({ error: 'Versão do site não encontrada.' });
    const files = await loadFiles(db, id);
    const content = await loadContent(db, id, files.map((f) => f.path));
    const zip = buildZip(files.map((f) => ({ path: f.path, content: content.get(f.path)! })), new Date(snapshot.created_at));
    await db.query('UPDATE site_snapshots SET exported_at = now() WHERE id = $1', [id]);
    await audit(db, { userId: req.currentUser!.id, action: 'site.exported', entity: 'site_snapshot', entityId: id, ip: req.ip, details: { files: files.length } });
    const stamp = new Date(snapshot.created_at).toISOString().slice(0, 16).replace(/[-:T]/g, '');
    reply.header('Content-Type', 'application/zip').header('Content-Disposition', `attachment; filename="institutovet-site-${stamp}.zip"`);
    return reply.send(zip);
  });
};
