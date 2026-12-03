import type { FastifyPluginAsync } from 'fastify';
import { z } from 'zod';
import { isoDate } from '../lib/dates.js';
import type { AppDeps } from '../server.js';
import { audit } from '../lib/audit.js';
import { runSingleRequest } from '../ai/single.js';
import { SUMMARY_SYSTEM, computeMetrics, headline, previousPeriod, type Period } from '../reports/metrics.js';

const date = isoDate;
const periodQuery = z.object({ from: date, to: date });

function checkPeriod(p: Period): string | null {
  if (p.to < p.from) return 'A data final deve ser depois da inicial.';
  if ((Date.parse(p.to) - Date.parse(p.from)) / 86_400_000 > 366) return 'Escolha um período de até um ano.';
  return null;
}

const priceBody = z.object({
  prices: z.array(z.object({
    model: z.string().trim().min(1).max(200),
    input_usd_per_mtok: z.number().min(0).max(100_000).nullable(),
    output_usd_per_mtok: z.number().min(0).max(100_000).nullable(),
    source_note: z.string().trim().max(300).default(''),
  })).max(200),
});

export const reportRoutes = ({ db, providers }: AppDeps): FastifyPluginAsync => async (app) => {
  const guard = { preHandler: app.requirePermission('reports.view') };

  app.get('/overview', guard, async (req, reply) => {
    const period = periodQuery.parse(req.query);
    const bad = checkPeriod(period);
    if (bad) return reply.code(400).send({ error: bad });
    const prev = previousPeriod(period);
    const [current, before] = await Promise.all([computeMetrics(db, period), computeMetrics(db, prev)]);
    const labels = Object.fromEntries([...providers.values()].map((p) => [p.id, p.label]));
    return { metrics: current, headline: headline(current), previous: { period: prev, headline: headline(before) }, providerLabels: labels };
  });

  /** Preços por modelo (informados pelo administrador). Lista também os modelos já usados sem preço. */
  app.get('/prices', guard, async () => {
    const { rows } = await db.query(
      `SELECT m.model, m.provider, p.input_usd_per_mtok::float8 AS input_usd_per_mtok, p.output_usd_per_mtok::float8 AS output_usd_per_mtok,
              p.source_note, p.updated_at
         FROM (SELECT DISTINCT model, provider FROM ai_responses WHERE model IS NOT NULL
               UNION SELECT model, NULL FROM ai_model_prices) m
         LEFT JOIN ai_model_prices p ON p.model = m.model
        ORDER BY m.model`,
    );
    // Um modelo pode aparecer com e sem fornecedor (UNION); fica a linha com fornecedor.
    const seen = new Map<string, (typeof rows)[number]>();
    for (const r of rows) if (!seen.has(r.model) || r.provider) seen.set(r.model, r);
    return { prices: [...seen.values()] };
  });

  app.put('/prices', { preHandler: app.requirePermission('ai.manage') }, async (req) => {
    const { prices } = priceBody.parse(req.body);
    const me = req.currentUser!;
    const changed: string[] = [];
    for (const p of prices) {
      if (p.input_usd_per_mtok === null || p.output_usd_per_mtok === null) {
        const r = await db.query('DELETE FROM ai_model_prices WHERE model = $1', [p.model]);
        if (r.rowCount) changed.push(`${p.model} (removido)`);
        continue;
      }
      const r = await db.query(
        `INSERT INTO ai_model_prices (model, input_usd_per_mtok, output_usd_per_mtok, source_note, updated_by)
         VALUES ($1, $2, $3, $4, $5)
         ON CONFLICT (model) DO UPDATE SET input_usd_per_mtok = EXCLUDED.input_usd_per_mtok, output_usd_per_mtok = EXCLUDED.output_usd_per_mtok,
           source_note = EXCLUDED.source_note, updated_by = EXCLUDED.updated_by, updated_at = now()
         WHERE ai_model_prices.input_usd_per_mtok IS DISTINCT FROM EXCLUDED.input_usd_per_mtok
            OR ai_model_prices.output_usd_per_mtok IS DISTINCT FROM EXCLUDED.output_usd_per_mtok
            OR ai_model_prices.source_note IS DISTINCT FROM EXCLUDED.source_note`,
        [p.model, p.input_usd_per_mtok, p.output_usd_per_mtok, p.source_note, me.id],
      );
      if (r.rowCount) changed.push(p.model);
    }
    if (changed.length) await audit(db, { userId: me.id, action: 'reports.prices_updated', entity: 'ai_model_prices', ip: req.ip, details: { models: changed } });
    return { changed };
  });

  /** Resumo executivo escrito por uma IA a partir SÓ dos números do relatório (fica no histórico). */
  app.post('/summary', { preHandler: [app.requirePermission('reports.view'), app.requirePermission('ai.use')] }, async (req, reply) => {
    const body = periodQuery.extend({ provider: z.string() }).parse(req.body);
    const period = { from: body.from, to: body.to };
    const bad = checkPeriod(period);
    if (bad) return reply.code(400).send({ error: bad });
    const provider = providers.get(body.provider);
    if (!provider?.isConfigured()) return reply.code(400).send({ error: 'A IA escolhida não está configurada.' });
    const prev = previousPeriod(period);
    const [current, before] = await Promise.all([computeMetrics(db, period), computeMetrics(db, prev)]);
    const data = {
      periodo: period, periodo_anterior: prev, principais: headline(current), principais_periodo_anterior: headline(before),
      detalhes: { ...current, ai: { ...current.ai, daily: undefined } },
      observacao_custos: 'Custos em dólares, só para modelos com preço cadastrado; buscas na internet não entram na estimativa.',
    };
    const result = await runSingleRequest(db, provider, {
      userId: req.currentUser!.id, title: `Resumo executivo ${period.from} a ${period.to}`, system: SUMMARY_SYSTEM,
      prompt: `Relatório gerencial em JSON:\n\n${JSON.stringify(data, null, 1)}`, maxOutputTokens: 2500,
    });
    if (result.status === 'failed' || !result.text) return reply.code(502).send({ error: result.error ?? 'A IA não respondeu.', requestId: result.requestId });
    return { text: result.text, requestId: result.requestId };
  });
};
