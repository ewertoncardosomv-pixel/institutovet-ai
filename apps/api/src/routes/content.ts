/**
 * Central de conteúdo com fluxo de aprovação.
 *
 *   rascunho ──enviar──▶ em revisão ──aprovar──▶ aprovado ──publicar──▶ publicado
 *      ▲                  │   │
 *      └─pedir ajustes────┘   └──recusar──▶ recusado ──reabrir──▶ rascunho
 *
 * Regras (aplicadas aqui no servidor, não só na tela):
 *  - só se edita em rascunho, aprovado ou publicado; editar algo aprovado/publicado volta para rascunho
 *    e a aprovação anterior deixa de valer (precisa aprovar de novo);
 *  - aprovar exige confirmar que fatos, doses e referências foram conferidos;
 *  - quem não é superadministrador não pode aprovar o próprio envio;
 *  - cada edição gera uma versão guardada; edição simultânea é barrada (controle de versão).
 */
import type { FastifyPluginAsync } from 'fastify';
import { z } from 'zod';
import type { AppDeps } from '../server.js';
import { countPendingMarkers, describePendingMarkers } from '../lib/markers.js';
import { audit } from '../lib/audit.js';
import { hasPermission, type CurrentUser } from '../lib/auth.js';
import type { Permission } from '../lib/permissions.js';
import { extractJsonObject } from '../lib/json.js';
import { runSingleRequest } from '../ai/single.js';

const TYPES = ['article', 'course_page', 'ebook_page', 'social_post', 'other'] as const;
const STATUSES = ['draft', 'in_review', 'approved', 'rejected', 'published'] as const;
type Status = (typeof STATUSES)[number];
type Action = 'submit' | 'approve' | 'request_changes' | 'reject' | 'reopen' | 'publish';

const TRANSITIONS: Record<Action, { from: Status[]; to: Status; perm: Permission; noteRequired?: boolean }> = {
  submit: { from: ['draft'], to: 'in_review', perm: 'content.edit' },
  approve: { from: ['in_review'], to: 'approved', perm: 'content.approve' },
  request_changes: { from: ['in_review'], to: 'draft', perm: 'content.approve', noteRequired: true },
  reject: { from: ['in_review'], to: 'rejected', perm: 'content.approve', noteRequired: true },
  reopen: { from: ['rejected'], to: 'draft', perm: 'content.edit' },
  publish: { from: ['approved'], to: 'published', perm: 'content.approve' },
};
const EDITABLE: Status[] = ['draft', 'approved', 'published'];

const SNAPSHOT_FIELDS = ['type', 'title', 'slug', 'body', 'excerpt', 'seo_title', 'seo_description', 'focus_keyword'] as const;

export function slugify(text: string): string {
  return text.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase()
    .replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 80);
}

const fields = {
  type: z.enum(TYPES),
  title: z.string().trim().min(3, 'O título precisa ter pelo menos 3 caracteres').max(300),
  slug: z.string().trim().max(120).transform((s) => slugify(s)),
  body: z.string().max(200_000),
  excerpt: z.string().trim().max(1000),
  seo_title: z.string().trim().max(200),
  seo_description: z.string().trim().max(500),
  focus_keyword: z.string().trim().max(120),
};

const createBody = z.object({
  type: fields.type.default('article'),
  title: fields.title.optional(),
  body: fields.body.optional(),
  sourceRequestId: z.string().uuid().optional(),
  sourceResponseId: z.string().uuid().optional(),
});
const updateBody = z.object({
  version: z.number().int().positive(),
  type: fields.type.optional(),
  title: fields.title.optional(),
  slug: fields.slug.optional(),
  body: fields.body.optional(),
  excerpt: fields.excerpt.optional(),
  seo_title: fields.seo_title.optional(),
  seo_description: fields.seo_description.optional(),
  focus_keyword: fields.focus_keyword.optional(),
});
const actionBody = z.object({
  note: z.string().trim().max(5000).optional(),
  factsChecked: z.boolean().optional(),
  url: z.string().trim().url('Informe o endereço (URL) onde o conteúdo foi publicado').optional(),
});
const listQuery = z.object({
  status: z.enum(STATUSES).optional(),
  type: z.enum(TYPES).optional(),
  q: z.string().trim().max(200).optional(),
});
const idParam = z.object({ id: z.string().uuid() });
const seoSuggestBody = z.object({ provider: z.string().min(1) });
const seoSchema = z.object({
  seo_title: z.string(),
  seo_description: z.string(),
  focus_keyword: z.string(),
  slug: z.string().optional(),
  excerpt: z.string().optional(),
});

interface ItemRow {
  id: string; type: string; status: Status; title: string; slug: string; body: string; excerpt: string;
  seo_title: string; seo_description: string; focus_keyword: string; version: number;
  source_request_id: string | null; submitted_by: string | null; approved_version: number | null;
  [k: string]: unknown;
}

export const contentRoutes = ({ db, providers }: AppDeps): FastifyPluginAsync => async (app) => {
  const canEdit = { preHandler: app.requirePermission('content.edit') };
  const viewGuard = {
    preHandler: async (req: Parameters<typeof app.authenticate>[0], reply: Parameters<typeof app.authenticate>[1]) => {
      await app.authenticate(req, reply);
      if (reply.sent) return;
      const me = req.currentUser!;
      if (!hasPermission(me, 'content.edit') && !hasPermission(me, 'content.approve')) {
        return reply.code(403).send({ error: 'Sem permissão para ver conteúdos.' });
      }
    },
  };

  async function getItem(id: string): Promise<ItemRow | undefined> {
    const { rows } = await db.query<ItemRow>('SELECT * FROM content_items WHERE id = $1', [id]);
    return rows[0];
  }

  async function saveRevision(client: { query: (sql: string, params: unknown[]) => Promise<unknown> }, item: ItemRow, userId: string) {
    const snapshot = Object.fromEntries(SNAPSHOT_FIELDS.map((f) => [f, item[f]]));
    await client.query(
      'INSERT INTO content_revisions (item_id, version, snapshot, edited_by) VALUES ($1, $2, $3, $4)',
      [item.id, item.version, JSON.stringify(snapshot), userId],
    );
  }

  // ---------- leitura ----------

  app.get('/', viewGuard, async (req) => {
    const q = listQuery.parse(req.query);
    const params: unknown[] = [];
    const where: string[] = [];
    if (q.status) { params.push(q.status); where.push(`c.status = $${params.length}`); }
    if (q.type) { params.push(q.type); where.push(`c.type = $${params.length}`); }
    if (q.q) { params.push(`%${q.q}%`); where.push(`(c.title ILIKE $${params.length} OR c.focus_keyword ILIKE $${params.length})`); }
    const { rows } = await db.query(
      `SELECT c.id, c.type, c.status, c.title, c.slug, c.focus_keyword, c.version, c.updated_at, c.published_url,
              length(c.body) AS body_chars, u.name AS updated_by_name
         FROM content_items c LEFT JOIN users u ON u.id = c.updated_by
         ${where.length ? `WHERE ${where.join(' AND ')}` : ''}
        ORDER BY c.updated_at DESC LIMIT 200`, params,
    );
    const counts = await db.query<{ status: Status; n: string }>('SELECT status, count(*) AS n FROM content_items GROUP BY status');
    return {
      items: rows,
      counts: Object.fromEntries(STATUSES.map((s) => [s, Number(counts.rows.find((r) => r.status === s)?.n ?? 0)])),
    };
  });

  app.get('/:id', viewGuard, async (req, reply) => {
    const { id } = idParam.parse(req.params);
    const { rows } = await db.query(
      `SELECT c.*, cu.name AS created_by_name, uu.name AS updated_by_name, su.name AS submitted_by_name,
              au.name AS approved_by_name, pu.name AS published_by_name
         FROM content_items c
         LEFT JOIN users cu ON cu.id = c.created_by LEFT JOIN users uu ON uu.id = c.updated_by
         LEFT JOIN users su ON su.id = c.submitted_by LEFT JOIN users au ON au.id = c.approved_by
         LEFT JOIN users pu ON pu.id = c.published_by
        WHERE c.id = $1`, [id],
    );
    if (!rows[0]) return reply.code(404).send({ error: 'Conteúdo não encontrado.' });
    const revisions = await db.query(
      `SELECT r.version, r.created_at, u.name AS edited_by_name FROM content_revisions r
         LEFT JOIN users u ON u.id = r.edited_by WHERE r.item_id = $1 ORDER BY r.version DESC`, [id],
    );
    const reviews = await db.query(
      `SELECT r.action, r.from_status, r.to_status, r.version, r.note, r.created_at, u.name AS user_name
         FROM content_reviews r LEFT JOIN users u ON u.id = r.user_id WHERE r.item_id = $1 ORDER BY r.created_at DESC, r.id DESC`, [id],
    );
    return { item: rows[0], revisions: revisions.rows, reviews: reviews.rows };
  });

  app.get('/:id/revisions/:version', viewGuard, async (req, reply) => {
    const { id, version } = z.object({ id: z.string().uuid(), version: z.coerce.number().int().positive() }).parse(req.params);
    const { rows } = await db.query('SELECT version, snapshot, created_at FROM content_revisions WHERE item_id = $1 AND version = $2', [id, version]);
    if (!rows[0]) return reply.code(404).send({ error: 'Versão não encontrada.' });
    return rows[0];
  });

  // ---------- criação e edição ----------

  app.post('/', canEdit, async (req, reply) => {
    const body = createBody.parse(req.body);
    const me = req.currentUser!;
    let text = body.body ?? '';
    let title = body.title ?? '';

    // Criar a partir de uma resposta de IA (resposta específica ou resultado final de uma colaboração).
    if (body.sourceRequestId) {
      const r = await db.query<{ user_id: string; title: string | null; final_output: string | null; prompt: string }>(
        'SELECT user_id, title, final_output, prompt FROM ai_requests WHERE id = $1', [body.sourceRequestId],
      );
      const request = r.rows[0];
      if (!request) return reply.code(404).send({ error: 'Solicitação de IA não encontrada.' });
      if (request.user_id !== me.id && !hasPermission(me, 'history.view')) {
        return reply.code(403).send({ error: 'Sem permissão para usar esta solicitação.' });
      }
      if (!body.body) {
        if (body.sourceResponseId) {
          const resp = await db.query<{ output: string | null }>(
            'SELECT output FROM ai_responses WHERE id = $1 AND request_id = $2', [body.sourceResponseId, body.sourceRequestId],
          );
          text = resp.rows[0]?.output ?? '';
        } else {
          text = request.final_output ?? '';
        }
        if (!text.trim()) return reply.code(400).send({ error: 'Essa resposta não tem texto para virar conteúdo.' });
      }
      title ||= request.title ?? '';
    }
    if (!title) title = firstHeading(text) ?? 'Conteúdo sem título';
    title = title.slice(0, 300);

    const { rows } = await db.query<ItemRow>(
      `INSERT INTO content_items (type, title, slug, body, source_request_id, created_by, updated_by)
       VALUES ($1, $2, $3, $4, $5, $6, $6) RETURNING *`,
      [body.type, title, slugify(title), text, body.sourceRequestId ?? null, me.id],
    );
    const item = rows[0]!;
    await saveRevision(db, item, me.id);
    await audit(db, {
      userId: me.id, action: 'content.created', entity: 'content', entityId: item.id, ip: req.ip,
      details: { title: item.title, type: item.type, fromAiRequest: body.sourceRequestId ?? null },
    });
    return reply.code(201).send({ item });
  });

  app.patch('/:id', canEdit, async (req, reply) => {
    const { id } = idParam.parse(req.params);
    const body = updateBody.parse(req.body);
    const me = req.currentUser!;
    const current = await getItem(id);
    if (!current) return reply.code(404).send({ error: 'Conteúdo não encontrado.' });
    if (!EDITABLE.includes(current.status)) {
      return reply.code(409).send({
        error: current.status === 'in_review'
          ? 'Este conteúdo está em revisão. Para editar, quem revisa precisa pedir ajustes (ou aguarde a decisão).'
          : 'Este conteúdo foi recusado. Reabra como rascunho para editar.',
      });
    }
    if (body.version !== current.version) {
      return reply.code(409).send({ error: 'Outra pessoa salvou este conteúdo enquanto você editava. Recarregue para ver a versão mais nova.' });
    }

    const changes: Record<string, unknown> = {};
    for (const f of SNAPSHOT_FIELDS) {
      const v = body[f];
      if (v !== undefined && v !== current[f]) changes[f] = v;
    }
    if (Object.keys(changes).length === 0) return { item: current, changed: false };

    const invalidates = current.status === 'approved' || current.status === 'published';
    const client = await db.connect();
    try {
      await client.query('BEGIN');
      const sets = Object.keys(changes).map((k, i) => `${k} = $${i + 3}`);
      const { rows } = await client.query<ItemRow>(
        `UPDATE content_items SET ${sets.join(', ')}, version = version + 1, updated_by = $2, updated_at = now()
           ${invalidates ? ", status = 'draft', approved_by = NULL, approved_at = NULL, approved_version = NULL" : ''}
          WHERE id = $1 AND version = ${current.version} RETURNING *`,
        [id, me.id, ...Object.values(changes)],
      );
      const item = rows[0];
      if (!item) {
        await client.query('ROLLBACK');
        return reply.code(409).send({ error: 'Outra pessoa salvou este conteúdo enquanto você editava. Recarregue para ver a versão mais nova.' });
      }
      await saveRevision(client, item, me.id);
      if (invalidates) {
        await client.query(
          `INSERT INTO content_reviews (item_id, action, from_status, to_status, version, note, user_id)
           VALUES ($1, 'invalidate', $2, 'draft', $3, 'Editado depois de aprovado: precisa de nova aprovação.', $4)`,
          [id, current.status, item.version, me.id],
        );
      }
      await client.query('COMMIT');
      await audit(db, {
        userId: me.id, action: 'content.updated', entity: 'content', entityId: id, ip: req.ip,
        details: { version: item.version, fields: Object.keys(changes), approvalInvalidated: invalidates },
      });
      return { item, changed: true, approvalInvalidated: invalidates };
    } catch (err) {
      await client.query('ROLLBACK');
      throw err;
    } finally {
      client.release();
    }
  });

  // ---------- fluxo de aprovação ----------

  app.post('/:id/:action', { preHandler: app.authenticate }, async (req, reply) => {
    const { id, action } = z.object({ id: z.string().uuid(), action: z.enum(Object.keys(TRANSITIONS) as [Action, ...Action[]]) }).parse(req.params);
    const body = actionBody.parse(req.body ?? {});
    const me = req.currentUser!;
    const rule = TRANSITIONS[action];
    if (!hasPermission(me, rule.perm)) return reply.code(403).send({ error: 'Sem permissão para esta ação.' });

    const item = await getItem(id);
    if (!item) return reply.code(404).send({ error: 'Conteúdo não encontrado.' });
    if (!rule.from.includes(item.status)) {
      return reply.code(409).send({ error: `Ação não permitida para um conteúdo com situação "${item.status}".` });
    }
    const problem = checkAction(action, item, body, me);
    if (problem) return reply.code(400).send({ error: problem });

    const extra: Record<Action, string> = {
      submit: ', submitted_by = $3, submitted_at = now()',
      approve: ', approved_by = $3, approved_at = now(), approved_version = version',
      request_changes: '',
      reject: '',
      reopen: '',
      publish: ', published_by = $3, published_at = now(), published_url = $4',
    };
    const params: unknown[] = [id, rule.to, me.id];
    if (action === 'publish') params.push(body.url);
    // A condição "status = de onde veio" garante que duas decisões simultâneas não se atropelem.
    const { rows } = await db.query<ItemRow>(
      `UPDATE content_items SET status = $2, updated_by = $3, updated_at = now()${extra[action]}
        WHERE id = $1 AND status = ANY($${params.length + 1}::text[]) RETURNING *`,
      [...params, rule.from],
    );
    const updated = rows[0];
    if (!updated) return reply.code(409).send({ error: 'A situação deste conteúdo mudou. Recarregue a página.' });

    await db.query(
      `INSERT INTO content_reviews (item_id, action, from_status, to_status, version, note, user_id) VALUES ($1, $2, $3, $4, $5, $6, $7)`,
      [id, action, item.status, rule.to, item.version, body.note ?? null, me.id],
    );
    await audit(db, {
      userId: me.id, action: `content.${action}`, entity: 'content', entityId: id, ip: req.ip,
      details: { from: item.status, to: rule.to, version: item.version, note: body.note ?? null, url: body.url ?? null },
    });
    return { item: updated };
  });

  // ---------- sugestão de SEO pela IA ----------

  app.post('/:id/seo-suggest', canEdit, async (req, reply) => {
    const { id } = idParam.parse(req.params);
    const { provider: providerId } = seoSuggestBody.parse(req.body);
    const item = await getItem(id);
    if (!item) return reply.code(404).send({ error: 'Conteúdo não encontrado.' });
    if (!item.body.trim()) return reply.code(400).send({ error: 'Escreva o texto antes de pedir sugestões de SEO.' });
    const provider = providers.get(providerId);
    if (!provider?.isConfigured()) return reply.code(400).send({ error: 'Essa IA não está configurada.' });

    const result = await runSingleRequest(db, provider, {
      userId: req.currentUser!.id,
      title: `Sugestão de SEO: ${item.title}`.slice(0, 200),
      maxOutputTokens: 1500,
      system: [
        'Você é especialista em SEO para conteúdo de medicina veterinária em português do Brasil.',
        'Use apenas o que está no texto: não invente dados, promessas ou afirmações clínicas.',
      ].join('\n'),
      prompt: [
        `Título atual: ${item.title}`,
        `Tipo de conteúdo: ${item.type}`,
        '--- TEXTO ---',
        item.body.slice(0, 12_000),
        '--- FIM DO TEXTO ---',
        'Sugira os campos de SEO para este conteúdo. Regras:',
        '- seo_title: até 60 caracteres, com a palavra-chave principal perto do início;',
        '- seo_description: entre 120 e 155 caracteres, convidativa e fiel ao texto;',
        '- focus_keyword: a expressão que um veterinário ou tutor digitaria no Google (2 a 5 palavras);',
        '- slug: curto, minúsculas, palavras separadas por hífen, sem acentos;',
        '- excerpt: resumo de 1 a 2 frases.',
        'Responda APENAS com JSON: {"seo_title":"...","seo_description":"...","focus_keyword":"...","slug":"...","excerpt":"..."}',
      ].join('\n'),
    });
    if (result.status === 'failed') return reply.code(502).send({ error: result.error, requestId: result.requestId });
    const parsed = seoSchema.safeParse(extractJsonObject(result.text ?? ''));
    if (!parsed.success) {
      return reply.code(502).send({ error: 'A IA não devolveu as sugestões no formato esperado. Tente de novo ou use outra IA.', requestId: result.requestId });
    }
    const s = parsed.data;
    return {
      requestId: result.requestId,
      provider: provider.id,
      suggestion: {
        seo_title: s.seo_title.trim(),
        seo_description: s.seo_description.trim(),
        focus_keyword: s.focus_keyword.trim(),
        slug: slugify(s.slug ?? s.focus_keyword),
        excerpt: (s.excerpt ?? '').trim(),
      },
    };
  });
};

function checkAction(action: Action, item: ItemRow, body: z.infer<typeof actionBody>, me: CurrentUser): string | null {
  if (TRANSITIONS[action].noteRequired && !body.note) return 'Escreva uma observação explicando o motivo.';
  if (action === 'submit') {
    if (!item.body.trim()) return 'O conteúdo está vazio.';
    if (item.title.trim().length < 3) return 'Dê um título ao conteúdo.';
  }
  if (action === 'approve') {
    if (body.factsChecked !== true) return 'Para aprovar, confirme que conferiu fatos, doses e referências.';
    if (item.submitted_by === me.id && !me.isSuperadmin) return 'Outra pessoa precisa aprovar: você enviou este conteúdo para revisão.';
    const pending = countPendingMarkers(item.body);
    if (pending.total) {
      return `O texto ainda tem ${describePendingMarkers(pending)}. Peça ajustes para que cada ponto seja conferido e a marcação removida antes de aprovar.`;
    }
  }
  if (action === 'publish' && !body.url) return 'Informe o endereço (URL) onde o conteúdo foi publicado.';
  return null;
}

function firstHeading(text: string): string | null {
  const m = /^\s{0,3}#{1,3}\s+(.+?)\s*#*\s*$/m.exec(text);
  return m?.[1]?.replace(/[*_`]/g, '').trim() || null;
}
