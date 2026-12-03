import type { FastifyPluginAsync } from 'fastify';
import { z } from 'zod';
import { isoDate } from '../lib/dates.js';
import type { AppDeps } from '../server.js';
import { audit } from '../lib/audit.js';
import { runSingleRequest } from '../ai/single.js';
import { splitFinalOutput } from '../articles/templates.js';
import { COPY_SYSTEM, PIECES, copyPrompt, getPiece, type CatalogItem } from '../catalog/copy.js';
import { slugify } from './content.js';

/** Colunas devolvidas (data como texto para não sofrer com fuso horário; carga horária como número). */
export const CATALOG_COLUMNS = `id, kind, status, title, subtitle, authors, summary, audience, outcomes, program, differentials,
  modality, workload_hours::float8 AS workload_hours, start_date::text AS start_date, location, certificate,
  pages, formats, isbn, price_cents, price_note, sales_url, internal_notes, version,
  created_by, updated_by, created_at, updated_at`;

const text = (max: number) => z.string().trim().max(max, `Texto longo demais (máximo ${max} caracteres).`);

const fields = z.object({
  title: z.string().trim().min(3, 'Informe o título (mínimo 3 caracteres).').max(300),
  subtitle: text(300).default(''),
  authors: text(3000).default(''),
  summary: text(5000).default(''),
  audience: text(2000).default(''),
  outcomes: text(5000).default(''),
  program: text(15000).default(''),
  differentials: text(3000).default(''),
  modality: z.enum(['online', 'presencial', 'hibrido']).nullable().default(null),
  workload_hours: z.number().positive('A carga horária deve ser maior que zero.').max(10000).nullable().default(null),
  start_date: isoDate.nullable().default(null),
  location: text(500).default(''),
  certificate: z.boolean().nullable().default(null),
  pages: z.number().int().positive('O número de páginas deve ser maior que zero.').max(100000).nullable().default(null),
  formats: text(300).default(''),
  isbn: text(40).default(''),
  price_cents: z.number().int().min(0, 'O preço não pode ser negativo.').max(100_000_000).nullable().default(null),
  price_note: text(300).default(''),
  sales_url: z.union([z.literal(''), z.string().trim().url('Link de venda inválido (comece com https://).').max(1000)]).default(''),
  internal_notes: text(5000).default(''),
});

const createBody = fields.extend({ kind: z.enum(['course', 'ebook']) });
const updateBody = fields.partial().extend({ version: z.number().int().positive(), status: z.enum(['draft', 'active', 'archived']).optional() });
const generateBody = z.object({
  piece: z.string(),
  provider: z.string(),
  extra: text(2000).default(''),
});

const EDITABLE = Object.keys(fields.shape) as (keyof z.infer<typeof fields>)[];

export async function loadCatalogItem(db: AppDeps['db'], id: string) {
  return (await db.query<CatalogItem & { version: number; internal_notes: string }>(`SELECT ${CATALOG_COLUMNS} FROM catalog_items WHERE id = $1`, [id])).rows[0];
}

export const catalogRoutes = ({ db, providers }: AppDeps): FastifyPluginAsync => async (app) => {
  const viewGuard = { preHandler: app.authenticate };
  const editGuard = { preHandler: app.requirePermission('catalog.edit') };

  const load = (id: string) => loadCatalogItem(db, id);

  app.get('/pieces', viewGuard, async () => ({
    pieces: PIECES.map((p) => ({ id: p.id, name: p.name, description: p.description })),
  }));

  app.get('/', viewGuard, async (req) => {
    const q = z.object({
      kind: z.enum(['course', 'ebook']).optional(),
      status: z.enum(['draft', 'active', 'archived']).optional(),
      search: z.string().trim().max(200).optional(),
    }).parse(req.query);
    const where: string[] = [];
    const params: unknown[] = [];
    if (q.kind) { params.push(q.kind); where.push(`c.kind = $${params.length}`); }
    if (q.status) { params.push(q.status); where.push(`c.status = $${params.length}`); }
    else where.push(`c.status <> 'archived'`);
    if (q.search) { params.push(`%${q.search}%`); where.push(`(c.title ILIKE $${params.length} OR c.authors ILIKE $${params.length})`); }
    const { rows } = await db.query(
      `SELECT c.id, c.kind, c.status, c.title, c.subtitle, c.price_cents, c.start_date::text AS start_date, c.modality, c.sales_url, c.updated_at,
              (SELECT count(*)::int FROM content_items ci WHERE ci.catalog_item_id = c.id) AS contents
         FROM catalog_items c ${where.length ? `WHERE ${where.join(' AND ')}` : ''}
        ORDER BY c.updated_at DESC LIMIT 300`,
      params,
    );
    return { items: rows };
  });

  app.get('/:id', viewGuard, async (req, reply) => {
    const { id } = z.object({ id: z.string().uuid() }).parse(req.params);
    const item = await load(id);
    if (!item) return reply.code(404).send({ error: 'Curso ou eBook não encontrado.' });
    const contents = await db.query(
      `SELECT id, type, status, title, updated_at FROM content_items WHERE catalog_item_id = $1 ORDER BY created_at DESC`, [id],
    );
    return { item, contents: contents.rows };
  });

  app.post('/', editGuard, async (req, reply) => {
    const body = createBody.parse(req.body);
    const me = req.currentUser!;
    const cols = ['kind', ...EDITABLE];
    const values = cols.map((c) => body[c as keyof typeof body]);
    const { rows } = await db.query<{ id: string }>(
      `INSERT INTO catalog_items (${cols.join(', ')}, created_by, updated_by)
       VALUES (${cols.map((_, i) => `$${i + 1}`).join(', ')}, $${cols.length + 1}, $${cols.length + 1}) RETURNING id`,
      [...values, me.id],
    );
    const id = rows[0]!.id;
    await audit(db, { userId: me.id, action: 'catalog.created', entity: 'catalog', entityId: id, ip: req.ip, details: { kind: body.kind, title: body.title } });
    return reply.code(201).send({ item: await load(id) });
  });

  app.put('/:id', editGuard, async (req, reply) => {
    const { id } = z.object({ id: z.string().uuid() }).parse(req.params);
    const body = updateBody.parse(req.body);
    const me = req.currentUser!;
    const current = await load(id);
    if (!current) return reply.code(404).send({ error: 'Curso ou eBook não encontrado.' });
    if (body.version !== current.version) {
      return reply.code(409).send({ error: 'Outra pessoa salvou este cadastro enquanto você editava. Recarregue para ver a versão mais nova.' });
    }
    // Só os campos que vieram de fato na requisição (os valores padrão do esquema não contam como mudança).
    const sent = new Set(Object.keys((req.body ?? {}) as object));
    const changes: Record<string, unknown> = {};
    for (const key of [...EDITABLE, 'status' as const]) {
      if (!sent.has(key) || body[key] === undefined) continue;
      const before = current[key as keyof typeof current];
      if (JSON.stringify(before ?? null) !== JSON.stringify(body[key] ?? null)) changes[key] = body[key];
    }
    if (Object.keys(changes).length === 0) return { item: current };
    const sets = Object.keys(changes).map((k, i) => `${k} = $${i + 3}`);
    const { rows } = await db.query<{ id: string }>(
      `UPDATE catalog_items SET ${sets.join(', ')}, version = version + 1, updated_by = $2, updated_at = now()
        WHERE id = $1 AND version = ${current.version} RETURNING id`,
      [id, me.id, ...Object.values(changes)],
    );
    if (!rows[0]) return reply.code(409).send({ error: 'Outra pessoa salvou este cadastro enquanto você editava. Recarregue para ver a versão mais nova.' });
    const statusChanged = 'status' in changes;
    await audit(db, {
      userId: me.id, action: statusChanged ? 'catalog.status_changed' : 'catalog.updated', entity: 'catalog', entityId: id, ip: req.ip,
      details: { title: current.title, fields: Object.keys(changes), ...(statusChanged ? { from: current.status, to: changes.status } : {}) },
    });
    return { item: await load(id) };
  });

  /** Gera um texto de divulgação com uma IA; o resultado vira RASCUNHO na Central de Conteúdo. */
  app.post('/:id/generate', { preHandler: [app.requirePermission('ai.use'), app.requirePermission('content.edit')] }, async (req, reply) => {
    const { id } = z.object({ id: z.string().uuid() }).parse(req.params);
    const body = generateBody.parse(req.body);
    const me = req.currentUser!;
    const item = await load(id);
    if (!item) return reply.code(404).send({ error: 'Curso ou eBook não encontrado.' });
    if (item.status === 'archived') return reply.code(409).send({ error: 'Este cadastro está arquivado. Reative-o antes de gerar textos.' });
    const piece = getPiece(body.piece);
    if (!piece) return reply.code(400).send({ error: 'Tipo de texto desconhecido.' });
    const provider = providers.get(body.provider);
    if (!provider?.isConfigured()) return reply.code(400).send({ error: 'A IA escolhida não está configurada.' });

    const title = `${piece.titlePrefix}: ${item.title}`.slice(0, 300);
    const result = await runSingleRequest(db, provider, {
      userId: me.id, title, system: COPY_SYSTEM, prompt: copyPrompt(piece, item, body.extra), maxOutputTokens: piece.maxOutputTokens,
    });
    if (result.status === 'failed' || !result.text?.trim()) {
      return reply.code(502).send({ error: result.error ?? 'A IA não devolveu texto.', requestId: result.requestId });
    }
    const { body: copy, verification } = splitFinalOutput(result.text);
    const notes = verification || 'A IA não separou a lista do que conferir. Revise o texto inteiro, em especial cada [INFORMAÇÃO NECESSÁRIA].';
    const type = piece.contentType(item.kind);
    const created = await db.query<{ id: string; version: number }>(
      `INSERT INTO content_items (type, title, slug, body, verification_notes, source_request_id, catalog_item_id, created_by, updated_by)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $8) RETURNING id, version`,
      [type, title, slugify(item.title), copy, notes, result.requestId, item.id, me.id],
    );
    const content = created.rows[0]!;
    await db.query(
      `INSERT INTO content_revisions (item_id, version, snapshot, edited_by) VALUES ($1, $2, $3, $4)`,
      [content.id, content.version, JSON.stringify({ type, title, slug: slugify(item.title), body: copy, excerpt: '', seo_title: '', seo_description: '', focus_keyword: '' }), me.id],
    );
    await audit(db, {
      userId: me.id, action: 'catalog.copy_generated', entity: 'catalog', entityId: item.id, ip: req.ip,
      details: { piece: piece.id, provider: provider.id, contentId: content.id, aiRequest: result.requestId },
    });
    await audit(db, { userId: me.id, action: 'content.created', entity: 'content', entityId: content.id, details: { title, fromAiRequest: result.requestId, catalogItem: item.id } });
    return reply.code(201).send({ contentId: content.id, requestId: result.requestId });
  });
};
