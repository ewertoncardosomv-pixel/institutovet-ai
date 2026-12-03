import type { FastifyPluginAsync } from 'fastify';
import { z } from 'zod';
import { isoDate } from '../lib/dates.js';
import type { AppDeps } from '../server.js';
import type { Db } from '../lib/db.js';
import { audit } from '../lib/audit.js';
import { runSingleRequest } from '../ai/single.js';
import { splitFinalOutput } from '../articles/templates.js';
import type { TrendReport } from '../trends/research.js';
import {
  CHANNELS, CHANNEL_IDS, PLANNER_SYSTEM, WRITER_SYSTEM, contentTypeFor, parsePlan, plannerPrompt, writerPrompt,
  type Channel, type PlanMaterial,
} from '../marketing/plan.js';
import { loadCatalogItem } from './catalog.js';
import { slugify } from './content.js';

const STATUSES = ['idea', 'in_production', 'ready', 'published', 'cancelled'] as const;
const date = isoDate;
const channel = z.enum(CHANNEL_IDS as [Channel, ...Channel[]]);
const txt = (max: number) => z.string().trim().max(max);

const postFields = z.object({
  channel,
  planned_date: date,
  topic: z.string().trim().min(3, 'Informe o tema (mínimo 3 caracteres).').max(300),
  objective: txt(200).default(''),
  format: txt(100).default(''),
  angle: txt(500).default(''),
  notes: txt(3000).default(''),
  catalog_item_id: z.string().uuid().nullable().default(null),
  article_id: z.string().uuid().nullable().default(null),
  trend_request_id: z.string().uuid().nullable().default(null),
  trend_index: z.number().int().min(0).max(50).nullable().default(null),
});
const updateBody = postFields.partial().extend({
  version: z.number().int().positive(),
  status: z.enum(STATUSES).optional(),
  published_url: z.union([z.literal(''), z.string().trim().url('Endereço do post publicado inválido (comece com https://).').max(1000)]).optional(),
});
const planBody = z.object({
  start: date,
  end: date,
  channels: z.array(z.object({ channel, perWeek: z.number().int().min(1).max(14) })).min(1, 'Escolha pelo menos um canal.').max(9),
  objectives: txt(2000).default(''),
  provider: z.string(),
});
const generateBody = z.object({ provider: z.string(), extra: txt(2000).default('') });

const POST_SELECT = `
  SELECT p.id, p.channel, p.planned_date::text AS planned_date, p.topic, p.objective, p.format, p.angle, p.status, p.notes,
         p.catalog_item_id, p.trend_request_id, p.trend_index, p.article_id, p.content_item_id, p.published_url, p.published_at,
         p.plan_request_id, p.version, p.updated_at, p.media_url, p.buffer_channel_id, p.buffer_channel_name, p.buffer_service,
         p.buffer_post_id, p.buffer_status, p.buffer_due_at, p.buffer_error, p.buffer_sent_at, p.buffer_synced_at,
         p.image_path, p.image_approved_at, p.carousel_approved_at, p.video_path, p.video_approved_at,
         ci.title AS catalog_title, ar.title AS article_title, tr.title AS trend_report_title,
         tr.report->'tendencias'->(p.trend_index)->>'titulo' AS trend_title,
         c.status AS content_status, c.title AS content_title
    FROM marketing_posts p
    LEFT JOIN catalog_items ci ON ci.id = p.catalog_item_id
    LEFT JOIN content_items ar ON ar.id = p.article_id
    LEFT JOIN ai_requests tr ON tr.id = p.trend_request_id
    LEFT JOIN content_items c ON c.id = p.content_item_id`;

/** Material que o planejamento pode usar (só o que já existe no sistema, com fontes/aprovação). */
async function loadMaterial(db: Db): Promise<PlanMaterial> {
  const catalog = (await db.query<{ id: string; kind: string; title: string; status: string; start_date: string | null }>(
    `SELECT id, kind, title, status, start_date::text AS start_date FROM catalog_items WHERE status <> 'archived' ORDER BY updated_at DESC LIMIT 30`,
  )).rows.map((r, i) => ({ code: `C${i + 1}`, ...r }));
  const reports = (await db.query<{ id: string; title: string; report: TrendReport }>(
    `SELECT id, title, report FROM ai_requests WHERE mode = 'research' AND status = 'completed' AND report IS NOT NULL ORDER BY created_at DESC LIMIT 3`,
  )).rows;
  const trends: PlanMaterial['trends'] = [];
  for (const r of reports) {
    r.report.tendencias.forEach((t, index) => {
      trends.push({ code: `T${trends.length + 1}`, requestId: r.id, index, title: t.titulo, evidence: t.evidencia, report: r.title.replace(/^Tendências: /, '') });
    });
  }
  const articles = (await db.query<{ id: string; title: string }>(
    `SELECT id, title FROM content_items WHERE type = 'article' AND status IN ('approved', 'published') ORDER BY updated_at DESC LIMIT 20`,
  )).rows.map((r, i) => ({ code: `A${i + 1}`, ...r }));
  return { catalog, trends, articles };
}

function todayBR(): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Sao_Paulo' }).format(new Date());
}

export const marketingRoutes = ({ db, providers }: AppDeps): FastifyPluginAsync => async (app) => {
  const viewGuard = { preHandler: app.authenticate };
  const editGuard = { preHandler: app.requirePermission('marketing.edit') };

  const loadPost = async (id: string) => (await db.query(`${POST_SELECT} WHERE p.id = $1`, [id])).rows[0];

  app.get('/options', viewGuard, async () => {
    const m = await loadMaterial(db);
    return {
      channels: Object.entries(CHANNELS).map(([id, label]) => ({ id, label })),
      material: {
        catalog: m.catalog.map(({ id, kind, title, status, start_date }) => ({ id, kind, title, status, start_date })),
        trends: m.trends.map(({ requestId, index, title, evidence, report }) => ({ requestId, index, title, evidence, report })),
        articles: m.articles.map(({ id, title }) => ({ id, title })),
      },
    };
  });

  app.get('/posts', viewGuard, async (req) => {
    const q = z.object({ from: date, to: date, channel: channel.optional(), status: z.enum(STATUSES).optional() }).parse(req.query);
    const params: unknown[] = [q.from, q.to];
    let where = 'p.planned_date BETWEEN $1 AND $2';
    if (q.channel) { params.push(q.channel); where += ` AND p.channel = $${params.length}`; }
    if (q.status) { params.push(q.status); where += ` AND p.status = $${params.length}`; }
    const { rows } = await db.query(`${POST_SELECT} WHERE ${where} ORDER BY p.planned_date, p.channel, p.created_at LIMIT 1000`, params);
    return { posts: rows };
  });

  app.get('/posts/:id', viewGuard, async (req, reply) => {
    const { id } = z.object({ id: z.string().uuid() }).parse(req.params);
    const post = await loadPost(id);
    return post ? { post } : reply.code(404).send({ error: 'Post não encontrado.' });
  });

  /** Textos de post (Central de Conteúdo) que ainda não estão ligados a outro post do calendário. */
  app.get('/posts/:id/content-options', editGuard, async (req) => {
    const { id } = z.object({ id: z.string().uuid() }).parse(req.params);
    const { rows } = await db.query(
      `SELECT c.id, c.title, c.status, c.updated_at FROM content_items c
        WHERE c.type = 'social_post' AND c.status IN ('draft', 'in_review', 'approved')
          AND NOT EXISTS (SELECT 1 FROM marketing_posts m WHERE m.content_item_id = c.id AND m.id <> $1 AND m.status <> 'cancelled')
        ORDER BY (c.status = 'approved') DESC, c.updated_at DESC LIMIT 50`, [id]);
    return { items: rows };
  });

  /** Usa no post um texto já existente na Central de Conteúdo (ex.: feito no Console). */
  app.post('/posts/:id/link-content', editGuard, async (req, reply) => {
    const { id } = z.object({ id: z.string().uuid() }).parse(req.params);
    const b = z.object({ version: z.number().int().positive(), contentId: z.string().uuid() }).parse(req.body);
    const me = req.currentUser!;
    const post = await loadPost(id);
    if (!post) return reply.code(404).send({ error: 'Post não encontrado.' });
    if (post.version !== b.version) return reply.code(409).send({ error: 'Outra pessoa alterou este post. Recarregue a página.' });
    if (post.status === 'published' || post.status === 'cancelled') return reply.code(409).send({ error: 'Post publicado ou cancelado não recebe outro texto.' });
    if (post.content_item_id && post.content_status !== 'rejected') {
      return reply.code(409).send({ error: 'Este post já tem um texto. Para trocar, recuse o atual na Central de Conteúdo.' });
    }
    const c = (await db.query<{ type: string; status: string; title: string }>('SELECT type, status, title FROM content_items WHERE id = $1', [b.contentId])).rows[0];
    if (!c) return reply.code(404).send({ error: 'Texto não encontrado.' });
    if (c.type !== 'social_post') return reply.code(400).send({ error: 'Só textos do tipo "Post para rede social" podem ser usados aqui. Mude o tipo na Central de Conteúdo.' });
    if (!['draft', 'in_review', 'approved'].includes(c.status)) return reply.code(409).send({ error: 'Este texto foi recusado ou já publicado.' });
    const other = await db.query(`SELECT 1 FROM marketing_posts WHERE content_item_id = $1 AND id <> $2 AND status <> 'cancelled'`, [b.contentId, id]);
    if (other.rowCount) return reply.code(409).send({ error: 'Este texto já está ligado a outro post do calendário.' });
    await db.query(
      `UPDATE marketing_posts SET content_item_id = $2, status = CASE WHEN status = 'idea' THEN 'in_production' ELSE status END,
              version = version + 1, updated_by = $3, updated_at = now() WHERE id = $1`, [id, b.contentId, me.id]);
    await audit(db, { userId: me.id, action: 'marketing.content_linked', entity: 'marketing_post', entityId: id, ip: req.ip,
      details: { contentId: b.contentId, title: c.title } });
    return { post: await loadPost(id) };
  });

  app.post('/posts', editGuard, async (req, reply) => {
    const b = postFields.parse(req.body);
    const me = req.currentUser!;
    const cols = Object.keys(b);
    const { rows } = await db.query<{ id: string }>(
      `INSERT INTO marketing_posts (${cols.join(', ')}, created_by, updated_by)
       VALUES (${cols.map((_, i) => `$${i + 1}`).join(', ')}, $${cols.length + 1}, $${cols.length + 1}) RETURNING id`,
      [...Object.values(b), me.id],
    );
    await audit(db, { userId: me.id, action: 'marketing.post_created', entity: 'marketing_post', entityId: rows[0]!.id, ip: req.ip, details: { channel: b.channel, date: b.planned_date, topic: b.topic } });
    return reply.code(201).send({ post: await loadPost(rows[0]!.id) });
  });

  app.put('/posts/:id', editGuard, async (req, reply) => {
    const { id } = z.object({ id: z.string().uuid() }).parse(req.params);
    const body = updateBody.parse(req.body);
    const sent = new Set(Object.keys((req.body ?? {}) as object));
    const me = req.currentUser!;
    const cur = await loadPost(id);
    if (!cur) return reply.code(404).send({ error: 'Post não encontrado.' });
    if (body.version !== cur.version) return reply.code(409).send({ error: 'Outra pessoa alterou este post. Recarregue a página.' });

    const changes: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(body)) {
      if (k === 'version' || !sent.has(k)) continue;
      if (JSON.stringify(cur[k] ?? null) !== JSON.stringify(v ?? null)) changes[k] = k === 'published_url' && v === '' ? null : v;
    }
    const next = changes.status as string | undefined;
    // Regra do projeto: nada é publicado sem aprovação.
    if (next === 'ready' || next === 'published') {
      if (!cur.content_item_id || !['approved', 'published'].includes(cur.content_status)) {
        return reply.code(409).send({ error: 'O texto deste post ainda não foi aprovado na Central de Conteúdo. Gere o texto, envie para revisão e aprove antes.' });
      }
    }
    if (next === 'published') {
      const url = (changes.published_url as string | undefined) ?? cur.published_url;
      if (!url) return reply.code(400).send({ error: 'Informe o endereço (URL) do post publicado.' });
      changes.published_at = new Date();
    }
    if (next && next !== 'published' && cur.status === 'published') changes.published_at = null;
    if (Object.keys(changes).length === 0) return { post: cur };

    const sets = Object.keys(changes).map((k, i) => `${k} = $${i + 3}`);
    const { rows } = await db.query(
      `UPDATE marketing_posts SET ${sets.join(', ')}, version = version + 1, updated_by = $2, updated_at = now()
        WHERE id = $1 AND version = ${cur.version} RETURNING id`,
      [id, me.id, ...Object.values(changes)],
    );
    if (!rows[0]) return reply.code(409).send({ error: 'Outra pessoa alterou este post. Recarregue a página.' });
    await audit(db, {
      userId: me.id, action: next ? 'marketing.post_status' : 'marketing.post_updated', entity: 'marketing_post', entityId: id, ip: req.ip,
      details: { topic: cur.topic, fields: Object.keys(changes), ...(next ? { from: cur.status, to: next, url: changes.published_url ?? cur.published_url } : {}) },
    });
    return { post: await loadPost(id) };
  });

  /** Planejamento com IA: cria posts como "ideia" para revisão. Nada é publicado. */
  app.post('/plan', { preHandler: [app.requirePermission('marketing.edit'), app.requirePermission('ai.use')] }, async (req, reply) => {
    const body = planBody.parse(req.body);
    const me = req.currentUser!;
    if (body.end < body.start) return reply.code(400).send({ error: 'A data final deve ser depois da inicial.' });
    const days = (Date.parse(body.end) - Date.parse(body.start)) / 86_400_000 + 1;
    if (days > 62) return reply.code(400).send({ error: 'Planeje no máximo dois meses por vez.' });
    if (new Set(body.channels.map((c) => c.channel)).size !== body.channels.length) return reply.code(400).send({ error: 'Canal repetido.' });
    const provider = providers.get(body.provider);
    if (!provider?.isConfigured()) return reply.code(400).send({ error: 'A IA escolhida não está configurada.' });

    const material = await loadMaterial(db);
    const result = await runSingleRequest(db, provider, {
      userId: me.id, title: `Calendário de marketing ${body.start} a ${body.end}`, system: PLANNER_SYSTEM,
      prompt: plannerPrompt(body, material, todayBR()), maxOutputTokens: 8000,
    });
    if (result.status === 'failed' || !result.text) return reply.code(502).send({ error: result.error ?? 'A IA não respondeu.', requestId: result.requestId });
    let plan;
    try {
      plan = parsePlan(result.text, body, material);
    } catch (err) {
      return reply.code(502).send({ error: (err as Error).message, requestId: result.requestId });
    }
    const client = await db.connect();
    try {
      await client.query('BEGIN');
      for (const p of plan.posts) {
        await client.query(
          `INSERT INTO marketing_posts (channel, planned_date, topic, objective, format, angle, catalog_item_id, trend_request_id, trend_index, article_id, plan_request_id, created_by, updated_by)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $12)`,
          [p.channel, p.planned_date, p.topic, p.objective, p.format, p.angle, p.catalog_item_id, p.trend_request_id, p.trend_index, p.article_id, result.requestId, me.id],
        );
      }
      await client.query('COMMIT');
    } catch (err) {
      await client.query('ROLLBACK');
      throw err;
    } finally {
      client.release();
    }
    await audit(db, {
      userId: me.id, action: 'marketing.planned', entity: 'ai_request', entityId: result.requestId, ip: req.ip,
      details: { start: body.start, end: body.end, created: plan.posts.length, warnings: plan.warnings.length },
    });
    return reply.code(201).send({ created: plan.posts.length, warnings: plan.warnings, requestId: result.requestId });
  });

  /** Escreve o texto do post com IA; vira rascunho na Central de Conteúdo, ligado ao post. */
  app.post('/posts/:id/generate', {
    preHandler: [app.requirePermission('marketing.edit'), app.requirePermission('ai.use'), app.requirePermission('content.edit')],
  }, async (req, reply) => {
    const { id } = z.object({ id: z.string().uuid() }).parse(req.params);
    const body = generateBody.parse(req.body);
    const me = req.currentUser!;
    const post = await loadPost(id);
    if (!post) return reply.code(404).send({ error: 'Post não encontrado.' });
    if (post.status === 'published' || post.status === 'cancelled') return reply.code(409).send({ error: 'Post publicado ou cancelado não recebe texto novo.' });
    if (post.content_item_id && post.content_status !== 'rejected') {
      return reply.code(409).send({ error: 'Este post já tem um texto na Central de Conteúdo. Edite-o por lá (ou recuse-o para gerar outro).' });
    }
    const provider = providers.get(body.provider);
    if (!provider?.isConfigured()) return reply.code(400).send({ error: 'A IA escolhida não está configurada.' });

    const catalog = post.catalog_item_id ? await loadCatalogItem(db, post.catalog_item_id) : null;
    let trend = null;
    if (post.trend_request_id && post.trend_index !== null) {
      const r = (await db.query<{ report: TrendReport | null }>('SELECT report FROM ai_requests WHERE id = $1', [post.trend_request_id])).rows[0];
      trend = r?.report?.tendencias[post.trend_index] ?? null;
    }
    const article = post.article_id
      ? (await db.query<{ title: string; body: string }>(`SELECT title, body FROM content_items WHERE id = $1 AND status IN ('approved', 'published')`, [post.article_id])).rows[0] ?? null
      : null;

    const title = `${CHANNELS[post.channel as Channel]}: ${post.topic}`.slice(0, 300);
    const result = await runSingleRequest(db, provider, {
      userId: me.id, title, system: WRITER_SYSTEM, maxOutputTokens: 3000,
      prompt: writerPrompt({ channel: post.channel, topic: post.topic, objective: post.objective, format: post.format, angle: post.angle }, { catalog, trend, article }, body.extra),
    });
    if (result.status === 'failed' || !result.text?.trim()) return reply.code(502).send({ error: result.error ?? 'A IA não devolveu texto.', requestId: result.requestId });

    const { body: text, verification } = splitFinalOutput(result.text);
    const type = contentTypeFor(post.channel);
    const created = await db.query<{ id: string; version: number }>(
      `INSERT INTO content_items (type, title, slug, body, verification_notes, source_request_id, catalog_item_id, created_by, updated_by)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $8) RETURNING id, version`,
      [type, title, slugify(post.topic), text, verification || 'A IA não separou a lista do que conferir. Revise o texto inteiro.', result.requestId, post.catalog_item_id, me.id],
    );
    const content = created.rows[0]!;
    await db.query(
      `INSERT INTO content_revisions (item_id, version, snapshot, edited_by) VALUES ($1, $2, $3, $4)`,
      [content.id, content.version, JSON.stringify({ type, title, slug: slugify(post.topic), body: text, excerpt: '', seo_title: '', seo_description: '', focus_keyword: '' }), me.id],
    );
    await db.query(
      `UPDATE marketing_posts SET content_item_id = $2, status = CASE WHEN status = 'idea' THEN 'in_production' ELSE status END,
              version = version + 1, updated_by = $3, updated_at = now() WHERE id = $1`,
      [id, content.id, me.id],
    );
    await audit(db, { userId: me.id, action: 'content.created', entity: 'content', entityId: content.id, details: { title, fromAiRequest: result.requestId, marketingPost: id } });
    await audit(db, { userId: me.id, action: 'marketing.text_generated', entity: 'marketing_post', entityId: id, ip: req.ip, details: { contentId: content.id, provider: provider.id } });
    return reply.code(201).send({ contentId: content.id, post: await loadPost(id) });
  });
};
