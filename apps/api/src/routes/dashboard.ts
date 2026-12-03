import type { FastifyPluginAsync } from 'fastify';
import type { AppDeps } from '../server.js';

/** Indicadores do painel. Tudo vem do banco — se não houver uso, os números são zero. */
export const dashboardRoutes = ({ db, providers }: AppDeps): FastifyPluginAsync => async (app) => {
  app.get('/summary', { preHandler: app.authenticate }, async () => {
    const totals = await db.query<{ requests: string; last30: string; failed30: string }>(`
      SELECT count(*) AS requests,
             count(*) FILTER (WHERE created_at >= now() - interval '30 days') AS last30,
             count(*) FILTER (WHERE created_at >= now() - interval '30 days' AND status = 'failed') AS failed30
        FROM ai_requests`);

    const byProvider = await db.query<{ provider: string; responses: string; errors: string; avg_latency_ms: string | null; tokens: string | null }>(`
      SELECT provider,
             count(*) AS responses,
             count(*) FILTER (WHERE error IS NOT NULL) AS errors,
             round(avg(latency_ms) FILTER (WHERE error IS NULL)) AS avg_latency_ms,
             sum(coalesce(input_tokens, 0) + coalesce(output_tokens, 0)) AS tokens
        FROM ai_responses
       WHERE created_at >= now() - interval '30 days'
       GROUP BY provider`);

    // Série diária dos últimos 14 dias (dias sem uso aparecem com zero).
    const daily = await db.query<{ day: string; provider: string | null; n: string }>(`
      SELECT to_char(d.day, 'YYYY-MM-DD') AS day, s.provider, count(s.id) AS n
        FROM generate_series((now() - interval '13 days')::date, now()::date, interval '1 day') AS d(day)
        LEFT JOIN ai_responses s ON s.created_at::date = d.day::date
       GROUP BY d.day, s.provider
       ORDER BY d.day`);

    const recent = await db.query(`
      SELECT a.action, a.created_at, u.name AS user_name
        FROM audit_logs a LEFT JOIN users u ON u.id = a.user_id
       ORDER BY a.created_at DESC, a.id DESC LIMIT 8`);

    const days = [...new Set(daily.rows.map((r) => r.day))];
    const ids = [...providers.keys()];
    const series = ids.map((id) => ({
      provider: id,
      values: days.map((day) => Number(daily.rows.find((r) => r.day === day && r.provider === id)?.n ?? 0)),
    }));

    const t = totals.rows[0]!;
    return {
      totals: { requests: Number(t.requests), last30Days: Number(t.last30), failedLast30Days: Number(t.failed30) },
      providers: ids.map((id) => {
        const p = providers.get(id)!;
        const row = byProvider.rows.find((r) => r.provider === id);
        return {
          id, label: p.label, configured: p.isConfigured(),
          responses30d: Number(row?.responses ?? 0),
          errors30d: Number(row?.errors ?? 0),
          avgLatencyMs: row?.avg_latency_ms ? Number(row.avg_latency_ms) : null,
          tokens30d: Number(row?.tokens ?? 0),
        };
      }),
      daily: { days, series },
      recentActivity: recent.rows,
    };
  });
};
