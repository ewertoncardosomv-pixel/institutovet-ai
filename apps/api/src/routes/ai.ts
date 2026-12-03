import type { FastifyPluginAsync } from 'fastify';
import { z } from 'zod';
import type { AppDeps } from '../server.js';
import { audit } from '../lib/audit.js';
import { hasPermission } from '../lib/auth.js';
import { describeProviderError } from '../ai/types.js';
import { runSingleRequest } from '../ai/single.js';

const TEST_PROMPT = 'Teste de conexão do sistema INSTITUTOVET AI. Responda apenas: OK';

const providerParam = z.object({ id: z.string().min(1) });

const requestBody = z.object({
  provider: z.string().min(1),
  prompt: z.string().trim().min(1, 'Escreva a solicitação').max(100_000),
  system: z.string().trim().max(20_000).optional(),
  model: z.string().trim().max(200).optional(),
  title: z.string().trim().max(200).optional(),
});

const collaborationBody = z.object({
  prompt: z.string().trim().min(1, 'Escreva a solicitação').max(100_000),
  system: z.string().trim().max(20_000).optional(),
  title: z.string().trim().max(200).optional(),
  director: z.string().min(1, 'Escolha a IA diretora'),
  // Vazio = o diretor decide quem participa.
  participants: z.array(z.string()).max(20).optional(),
});

const listQuery = z.object({
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(20),
  provider: z.string().optional(),
});

export const aiRoutes = ({ db, providers, orchestrator }: AppDeps): FastifyPluginAsync => async (app) => {
  // Situação de cada IA: configurada ou não + último teste real registrado.
  app.get('/providers', { preHandler: app.authenticate }, async () => {
    const { rows } = await db.query<{ provider: string; model: string; ok: boolean; error: string | null; latency_ms: number | null; created_at: Date }>(`
      SELECT DISTINCT ON (provider) provider, model, ok, error, latency_ms, created_at
        FROM ai_provider_tests ORDER BY provider, created_at DESC`);
    const lastTest = new Map(rows.map((r) => [r.provider, r]));
    return {
      providers: [...providers.values()].map((p) => ({
        id: p.id,
        label: p.label,
        vendor: p.vendor,
        defaultModel: p.defaultModel,
        configured: p.isConfigured(),
        webSearch: typeof p.research === 'function',
        lastTest: lastTest.get(p.id) ?? null,
      })),
    };
  });

  app.post('/providers/:id/test', { preHandler: app.requirePermission('ai.manage') }, async (req, reply) => {
    const { id } = providerParam.parse(req.params);
    const provider = providers.get(id);
    if (!provider) return reply.code(404).send({ error: 'IA não encontrada.' });

    const started = Date.now();
    let ok = false;
    let error: string | null = null;
    let sample: string | null = null;
    let model = provider.defaultModel;
    try {
      const res = await provider.generate({ prompt: TEST_PROMPT, maxOutputTokens: 512 });
      ok = true;
      model = res.model;
      sample = res.text.slice(0, 200);
    } catch (err) {
      error = describeProviderError(provider.label, err);
    }
    const latency = Date.now() - started;
    await db.query(
      `INSERT INTO ai_provider_tests (provider, model, ok, error, latency_ms, tested_by) VALUES ($1, $2, $3, $4, $5, $6)`,
      [id, model, ok, error, latency, req.currentUser!.id],
    );
    await audit(db, {
      userId: req.currentUser!.id, action: 'ai.provider_tested', entity: 'ai_provider', entityId: id, ip: req.ip,
      details: { ok, model, latencyMs: latency, error },
    });
    return { ok, model, latencyMs: latency, error, sample };
  });

  app.get('/providers/:id/models', { preHandler: app.requirePermission('ai.manage') }, async (req, reply) => {
    const { id } = providerParam.parse(req.params);
    const provider = providers.get(id);
    if (!provider) return reply.code(404).send({ error: 'IA não encontrada.' });
    try {
      return { models: await provider.listModels(), defaultModel: provider.defaultModel };
    } catch (err) {
      return reply.code(502).send({ error: describeProviderError(provider.label, err) });
    }
  });

  // Modo colaborativo: o agente diretor coordena as IAs em segundo plano.
  // Responde na hora com o id; o painel acompanha pelo GET /requests/:id.
  app.post('/collaborations', { preHandler: app.requirePermission('ai.use') }, async (req, reply) => {
    const body = collaborationBody.parse(req.body);
    const director = providers.get(body.director);
    if (!director) return reply.code(404).send({ error: 'IA diretora não encontrada.' });
    if (!director.isConfigured()) return reply.code(400).send({ error: `${director.label} não está configurada (falta a chave no .env).` });

    const participants = [...new Set(body.participants ?? [])];
    for (const id of participants) {
      const p = providers.get(id);
      if (!p) return reply.code(400).send({ error: `IA participante desconhecida: ${id}.` });
      if (!p.isConfigured()) return reply.code(400).send({ error: `${p.label} não está configurada (falta a chave no .env).` });
    }
    const configuredCount = [...providers.values()].filter((p) => p.isConfigured()).length;
    if (configuredCount < 2) {
      return reply.code(400).send({ error: 'O modo colaborativo precisa de pelo menos duas IAs configuradas.' });
    }

    const me = req.currentUser!;
    const { rows } = await db.query<{ id: string }>(
      `INSERT INTO ai_requests (user_id, mode, title, system_prompt, prompt, status, director, participants, phase)
       VALUES ($1, 'collaborative', $2, $3, $4, 'running', $5, $6, 'planning') RETURNING id`,
      [me.id, body.title ?? null, body.system ?? null, body.prompt, director.id, participants.length ? participants : null],
    );
    const requestId = rows[0]!.id;
    await audit(db, {
      userId: me.id, action: 'ai.collaboration_started', entity: 'ai_request', entityId: requestId, ip: req.ip,
      details: { director: director.id, participants: participants.length ? participants : 'escolha do diretor' },
    });
    orchestrator.start({
      requestId, userId: me.id, prompt: body.prompt, system: body.system,
      directorId: director.id, participantIds: participants.length ? participants : undefined,
    });
    return reply.code(202).send({ id: requestId });
  });

  // Solicitação para UMA IA.
  app.post('/requests', { preHandler: app.requirePermission('ai.use') }, async (req, reply) => {
    const body = requestBody.parse(req.body);
    const provider = providers.get(body.provider);
    if (!provider) return reply.code(404).send({ error: 'IA não encontrada.' });
    if (!provider.isConfigured()) {
      return reply.code(400).send({ error: `${provider.label} ainda não está configurada (falta a chave no .env do backend).` });
    }
    const me = req.currentUser!;
    const { requestId, status } = await runSingleRequest(db, provider, {
      userId: me.id, prompt: body.prompt, system: body.system, model: body.model, title: body.title,
    });
    await audit(db, {
      userId: me.id, action: 'ai.request', entity: 'ai_request', entityId: requestId, ip: req.ip,
      details: { provider: provider.id, status },
    });
    return reply.code(201).send(await loadRequest(requestId));
  });

  app.get('/requests', { preHandler: app.authenticate }, async (req) => {
    const q = listQuery.parse(req.query);
    const me = req.currentUser!;
    const seeAll = hasPermission(me, 'history.view');
    const params: unknown[] = [];
    const where: string[] = [];
    if (!seeAll) { params.push(me.id); where.push(`r.user_id = $${params.length}`); }
    if (q.provider) { params.push(q.provider); where.push(`EXISTS (SELECT 1 FROM ai_responses x WHERE x.request_id = r.id AND x.provider = $${params.length})`); }
    const whereSql = where.length ? `WHERE ${where.join(' AND ')}` : '';

    const total = await db.query<{ n: string }>(`SELECT count(*) AS n FROM ai_requests r ${whereSql}`, params);
    params.push(q.pageSize, (q.page - 1) * q.pageSize);
    const { rows } = await db.query(`
      SELECT r.id, r.mode, r.title, left(r.prompt, 240) AS prompt_preview, r.status, r.created_at, r.finished_at,
             u.name AS user_name,
             COALESCE(array_agg(DISTINCT s.provider) FILTER (WHERE s.provider IS NOT NULL), '{}') AS providers
        FROM ai_requests r
        LEFT JOIN users u ON u.id = r.user_id
        LEFT JOIN ai_responses s ON s.request_id = r.id
        ${whereSql}
       GROUP BY r.id, u.name
       ORDER BY r.created_at DESC
       LIMIT $${params.length - 1} OFFSET $${params.length}`, params);
    return { items: rows, total: Number(total.rows[0]!.n), page: q.page, pageSize: q.pageSize };
  });

  app.get('/requests/:id', { preHandler: app.authenticate }, async (req, reply) => {
    const { id } = z.object({ id: z.string().uuid() }).parse(req.params);
    const data = await loadRequest(id);
    if (!data) return reply.code(404).send({ error: 'Solicitação não encontrada.' });
    const me = req.currentUser!;
    if (data.request.user_id !== me.id && !hasPermission(me, 'history.view')) {
      return reply.code(403).send({ error: 'Sem permissão para ver esta solicitação.' });
    }
    return data;
  });

  async function loadRequest(id: string) {
    const r = await db.query(`
      SELECT r.*, u.name AS user_name,
             (SELECT c.id FROM content_items c WHERE c.source_request_id = r.id ORDER BY c.created_at LIMIT 1) AS content_id
        FROM ai_requests r LEFT JOIN users u ON u.id = r.user_id WHERE r.id = $1`, [id]);
    if (!r.rows[0]) return null;
    const responses = await db.query(
      `SELECT id, provider, model, role, task, output, error, sources, queries, input_tokens, output_tokens, latency_ms, created_at
         FROM ai_responses WHERE request_id = $1 ORDER BY created_at`, [id]);
    return { request: r.rows[0], responses: responses.rows };
  }
};
