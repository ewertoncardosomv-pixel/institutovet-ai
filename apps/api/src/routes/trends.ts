import type { FastifyPluginAsync } from 'fastify';
import { z } from 'zod';
import type { AppDeps } from '../server.js';
import { audit } from '../lib/audit.js';
import { hasPermission } from '../lib/auth.js';
import { ResearchRunner, canResearch } from '../ai/research.js';
import { AUDIENCES, PERIODS } from '../trends/research.js';

const runBody = z.object({
  area: z.string().trim().min(3, 'Informe a área ou tema (mínimo 3 caracteres).').max(200, 'A área deve ter no máximo 200 caracteres.'),
  foco: z.string().trim().max(2000, 'O foco deve ter no máximo 2.000 caracteres.').default(''),
  publico: z.enum(['veterinarios', 'tutores', 'ambos']).default('veterinarios'),
  periodo: z.union([z.literal(30), z.literal(90), z.literal(365)]).default(90),
  researchers: z.array(z.string()).min(1, 'Escolha pelo menos uma IA para pesquisar.').max(10),
  consolidator: z.string().min(1),
});

export const trendRoutes = (deps: AppDeps): FastifyPluginAsync => async (app) => {
  const { db, providers } = deps;
  const runner = deps.research ?? new ResearchRunner(db, providers);

  app.get('/options', { preHandler: app.requirePermission('ai.use') }, async () => ({
    providers: [...providers.values()].map((p) => ({
      id: p.id, label: p.label, configured: p.isConfigured(), webSearch: typeof p.research === 'function',
    })),
    audiences: Object.entries(AUDIENCES).map(([value, label]) => ({ value, label })),
    periods: Object.entries(PERIODS).map(([value, label]) => ({ value: Number(value), label })),
  }));

  app.post('/runs', { preHandler: app.requirePermission('ai.use') }, async (req, reply) => {
    const body = runBody.parse(req.body);
    const researchers = [...new Set(body.researchers)];
    for (const id of researchers) {
      const p = providers.get(id);
      if (!canResearch(p)) return reply.code(400).send({ error: `${p?.label ?? id} não pode pesquisar na internet (sem chave ou sem suporte).` });
    }
    if (!providers.get(body.consolidator)?.isConfigured()) {
      return reply.code(400).send({ error: 'A IA escolhida para consolidar não está configurada.' });
    }
    const me = req.currentUser!;
    const inputs = { area: body.area, foco: body.foco || undefined, publico: body.publico, periodo: body.periodo };
    const title = `Tendências: ${body.area}`.slice(0, 200);
    const summary = [
      `Área: ${body.area}`, body.foco ? `Foco: ${body.foco}` : '',
      `Público: ${AUDIENCES[body.publico]}`, `Período: ${PERIODS[body.periodo]}`,
    ].filter(Boolean).join('\n');
    const plan = { researchers, consolidator: body.consolidator };
    const { rows } = await db.query<{ id: string }>(
      `INSERT INTO ai_requests (user_id, mode, title, prompt, status, phase, template, inputs, plan, participants, director)
       VALUES ($1, 'research', $2, $3, 'running', 'pesquisa', 'tendencias', $4, $5, $6, $7) RETURNING id`,
      [me.id, title, summary, JSON.stringify(inputs), JSON.stringify(plan), [...new Set([...researchers, body.consolidator])], body.consolidator],
    );
    const requestId = rows[0]!.id;
    await audit(db, { userId: me.id, action: 'ai.research_started', entity: 'ai_request', entityId: requestId, ip: req.ip, details: { area: body.area, researchers, consolidator: body.consolidator } });
    runner.start({ requestId, userId: me.id, title, inputs, researchers, consolidator: body.consolidator });
    return reply.code(202).send({ id: requestId });
  });

  app.get('/runs', { preHandler: app.requirePermission('ai.use') }, async (req) => {
    const me = req.currentUser!;
    const all = hasPermission(me, 'history.view');
    const { rows } = await db.query(
      `SELECT r.id, r.title, r.status, r.phase, r.error, r.created_at, r.finished_at, u.name AS user_name,
              jsonb_array_length(COALESCE(r.report->'tendencias', '[]'::jsonb)) AS trends
         FROM ai_requests r LEFT JOIN users u ON u.id = r.user_id
        WHERE r.mode = 'research' ${all ? '' : 'AND r.user_id = $1'}
        ORDER BY r.created_at DESC LIMIT 30`,
      all ? [] : [me.id],
    );
    return { runs: rows };
  });
};
