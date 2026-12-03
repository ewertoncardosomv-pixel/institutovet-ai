/**
 * Indicadores gerenciais calculados direto do banco para um período (datas no fuso de São Paulo).
 * Nada é estimado sem base: custo só aparece para modelos com preço informado pelo administrador.
 */
import type { Db } from '../lib/db.js';

export const TZ = 'America/Sao_Paulo';

export interface Period { from: string; to: string }

/** Período anterior com a mesma quantidade de dias, terminando na véspera do início. */
export function previousPeriod(p: Period): Period {
  const day = 86_400_000;
  const from = Date.parse(`${p.from}T00:00:00Z`);
  const to = Date.parse(`${p.to}T00:00:00Z`);
  const len = Math.round((to - from) / day) + 1;
  const prevTo = new Date(from - day);
  const prevFrom = new Date(from - len * day);
  const iso = (d: Date) => d.toISOString().slice(0, 10);
  return { from: iso(prevFrom), to: iso(prevTo) };
}

/** Condição SQL "coluna dentro do período" (início do dia `from` até o fim do dia `to`, em São Paulo). */
const inPeriod = (col: string) => `${col} >= ($1::date)::timestamp AT TIME ZONE '${TZ}' AND ${col} < ($2::date + 1)::timestamp AT TIME ZONE '${TZ}'`;

const num = (v: unknown) => (v === null || v === undefined ? 0 : Number(v));

export interface ModelUsage {
  provider: string; model: string; responses: number; errors: number; inputTokens: number; outputTokens: number;
  avgLatencyMs: number | null; costUsd: number | null; priced: boolean;
}

export interface Metrics {
  period: Period;
  ai: {
    requests: number; failedRequests: number;
    byMode: { mode: string; requests: number; failed: number }[];
    byProvider: { provider: string; responses: number; errors: number; inputTokens: number; outputTokens: number; avgLatencyMs: number | null; searches: number }[];
    byModel: ModelUsage[];
    costUsd: number | null;          // soma só dos modelos com preço
    unpricedModels: string[];        // modelos usados sem preço cadastrado
    searches: number;                // buscas na internet (cobradas à parte pelos fornecedores; fora da estimativa)
    topErrors: { error: string; n: number }[];
    daily: { day: string; responses: number; errors: number }[];
  };
  content: {
    createdByType: { type: string; n: number }[];
    created: number; submitted: number; approved: number; rejected: number; changesRequested: number; published: number;
    medianHoursToApproval: number | null;
    nowByStatus: { status: string; n: number }[];   // situação atual (não depende do período)
  };
  marketing: {
    planned: number;                                  // posts com data dentro do período
    byStatus: { status: string; n: number }[];
    byChannel: { channel: string; planned: number; published: number }[];
    overdue: number;                                  // data já passou e não foi publicado nem cancelado
  };
  catalog: { byKindStatus: { kind: string; status: string; n: number }[]; textsGenerated: number };
  research: { runs: number; completed: number; trends: number; sources: number };
  team: { user: string; actions: number; aiRequests: number; contentsCreated: number; approvals: number }[];
}

export async function computeMetrics(db: Db, p: Period): Promise<Metrics> {
  const args = [p.from, p.to];
  const q = async <T extends Record<string, unknown>>(sql: string, params: unknown[] = args) => (await db.query<T>(sql, params)).rows;

  // ---------------- IAs
  const reqTotals = (await q<{ requests: string; failed: string }>(
    `SELECT count(*) AS requests, count(*) FILTER (WHERE status = 'failed') AS failed FROM ai_requests WHERE ${inPeriod('created_at')}`))[0]!;
  const byMode = await q<{ mode: string; requests: string; failed: string }>(
    `SELECT mode, count(*) AS requests, count(*) FILTER (WHERE status = 'failed') AS failed FROM ai_requests WHERE ${inPeriod('created_at')} GROUP BY mode ORDER BY count(*) DESC`);
  const byProvider = await q<Record<string, string | null>>(
    `SELECT provider, count(*) AS responses, count(*) FILTER (WHERE error IS NOT NULL) AS errors,
            sum(coalesce(input_tokens, 0)) AS input_tokens, sum(coalesce(output_tokens, 0)) AS output_tokens,
            round(avg(latency_ms) FILTER (WHERE error IS NULL)) AS avg_latency_ms,
            sum(coalesce(array_length(queries, 1), 0)) AS searches
       FROM ai_responses WHERE ${inPeriod('created_at')} GROUP BY provider ORDER BY count(*) DESC`);
  const byModelRows = await q<Record<string, string | null>>(
    `SELECT r.provider, r.model, count(*) AS responses, count(*) FILTER (WHERE r.error IS NOT NULL) AS errors,
            sum(coalesce(r.input_tokens, 0)) AS input_tokens, sum(coalesce(r.output_tokens, 0)) AS output_tokens,
            round(avg(r.latency_ms) FILTER (WHERE r.error IS NULL)) AS avg_latency_ms,
            p.input_usd_per_mtok, p.output_usd_per_mtok
       FROM ai_responses r LEFT JOIN ai_model_prices p ON p.model = r.model
      WHERE ${inPeriod('r.created_at')}
      GROUP BY r.provider, r.model, p.input_usd_per_mtok, p.output_usd_per_mtok
      ORDER BY sum(coalesce(r.input_tokens, 0) + coalesce(r.output_tokens, 0)) DESC`);
  const byModel: ModelUsage[] = byModelRows.map((r) => {
    const priced = r.input_usd_per_mtok !== null && r.output_usd_per_mtok !== null;
    const inTok = num(r.input_tokens), outTok = num(r.output_tokens);
    return {
      provider: r.provider!, model: r.model!, responses: num(r.responses), errors: num(r.errors), inputTokens: inTok, outputTokens: outTok,
      avgLatencyMs: r.avg_latency_ms === null ? null : num(r.avg_latency_ms), priced,
      costUsd: priced ? (inTok * num(r.input_usd_per_mtok) + outTok * num(r.output_usd_per_mtok)) / 1_000_000 : null,
    };
  });
  const priced = byModel.filter((m) => m.priced);
  const unpricedModels = byModel.filter((m) => !m.priced && m.inputTokens + m.outputTokens > 0).map((m) => m.model);
  const topErrors = await q<{ error: string; n: string }>(
    `SELECT left(error, 160) AS error, count(*) AS n FROM ai_responses WHERE ${inPeriod('created_at')} AND error IS NOT NULL
      GROUP BY left(error, 160) ORDER BY count(*) DESC LIMIT 5`);
  const daily = await q<{ day: string; responses: string; errors: string }>(
    `SELECT to_char(d.day, 'YYYY-MM-DD') AS day, count(r.id) AS responses, count(r.id) FILTER (WHERE r.error IS NOT NULL) AS errors
       FROM generate_series($1::date, $2::date, interval '1 day') AS d(day)
       LEFT JOIN ai_responses r ON (r.created_at AT TIME ZONE '${TZ}')::date = d.day::date
      GROUP BY d.day ORDER BY d.day`);

  // ---------------- Conteúdo
  const createdByType = await q<{ type: string; n: string }>(
    `SELECT type, count(*) AS n FROM content_items WHERE ${inPeriod('created_at')} GROUP BY type ORDER BY count(*) DESC`);
  const reviews = await q<{ action: string; n: string }>(
    `SELECT action, count(*) AS n FROM content_reviews WHERE ${inPeriod('created_at')} GROUP BY action`);
  const rv = (a: string) => num(reviews.find((r) => r.action === a)?.n);
  // Tempo do primeiro envio para revisão até a aprovação, para aprovações feitas no período.
  const median = (await q<{ h: string | null }>(
    `SELECT percentile_cont(0.5) WITHIN GROUP (ORDER BY extract(epoch FROM (a.created_at - s.first_submit)) / 3600) AS h
       FROM content_reviews a
       JOIN LATERAL (SELECT min(created_at) AS first_submit FROM content_reviews s WHERE s.item_id = a.item_id AND s.action = 'submit' AND s.created_at <= a.created_at) s ON s.first_submit IS NOT NULL
      WHERE a.action = 'approve' AND ${inPeriod('a.created_at')}`))[0]!;
  const nowByStatus = await q<{ status: string; n: string }>(`SELECT status, count(*) AS n FROM content_items GROUP BY status ORDER BY status`, []);

  // ---------------- Marketing
  const mkStatus = await q<{ status: string; n: string }>(
    `SELECT status, count(*) AS n FROM marketing_posts WHERE planned_date BETWEEN $1 AND $2 GROUP BY status`);
  const mkChannel = await q<{ channel: string; planned: string; published: string }>(
    `SELECT channel, count(*) FILTER (WHERE status <> 'cancelled') AS planned, count(*) FILTER (WHERE status = 'published') AS published
       FROM marketing_posts WHERE planned_date BETWEEN $1 AND $2 GROUP BY channel ORDER BY count(*) DESC`);
  const overdue = (await q<{ n: string }>(
    `SELECT count(*) AS n FROM marketing_posts WHERE planned_date BETWEEN $1 AND $2
        AND planned_date < (now() AT TIME ZONE '${TZ}')::date AND status NOT IN ('published', 'cancelled')`))[0]!;

  // ---------------- Catálogo, pesquisas
  const catalog = await q<{ kind: string; status: string; n: string }>(`SELECT kind, status, count(*) AS n FROM catalog_items GROUP BY kind, status ORDER BY kind, status`, []);
  const catalogTexts = (await q<{ n: string }>(`SELECT count(*) AS n FROM content_items WHERE catalog_item_id IS NOT NULL AND ${inPeriod('created_at')}`))[0]!;
  const research = (await q<{ runs: string; completed: string; trends: string; sources: string }>(
    `SELECT count(*) AS runs, count(*) FILTER (WHERE status = 'completed') AS completed,
            coalesce(sum(jsonb_array_length(report->'tendencias')) FILTER (WHERE report IS NOT NULL), 0) AS trends,
            coalesce(sum(jsonb_array_length(report->'fontes')) FILTER (WHERE report IS NOT NULL), 0) AS sources
       FROM ai_requests WHERE mode = 'research' AND ${inPeriod('created_at')}`))[0]!;

  // ---------------- Equipe
  const team = await q<Record<string, string | null>>(
    `SELECT u.name AS user,
            (SELECT count(*) FROM audit_logs a WHERE a.user_id = u.id AND ${inPeriod('a.created_at')}) AS actions,
            (SELECT count(*) FROM ai_requests r WHERE r.user_id = u.id AND ${inPeriod('r.created_at')}) AS ai_requests,
            (SELECT count(*) FROM content_items c WHERE c.created_by = u.id AND ${inPeriod('c.created_at')}) AS contents,
            (SELECT count(*) FROM content_reviews v WHERE v.user_id = u.id AND v.action = 'approve' AND ${inPeriod('v.created_at')}) AS approvals
       FROM users u ORDER BY u.name`);

  return {
    period: p,
    ai: {
      requests: num(reqTotals.requests), failedRequests: num(reqTotals.failed),
      byMode: byMode.map((r) => ({ mode: r.mode, requests: num(r.requests), failed: num(r.failed) })),
      byProvider: byProvider.map((r) => ({
        provider: r.provider!, responses: num(r.responses), errors: num(r.errors), inputTokens: num(r.input_tokens), outputTokens: num(r.output_tokens),
        avgLatencyMs: r.avg_latency_ms === null ? null : num(r.avg_latency_ms), searches: num(r.searches),
      })),
      byModel,
      costUsd: priced.length ? priced.reduce((s, m) => s + (m.costUsd ?? 0), 0) : null,
      unpricedModels,
      searches: byProvider.reduce((s, r) => s + num(r.searches), 0),
      topErrors: topErrors.map((r) => ({ error: r.error, n: num(r.n) })),
      daily: daily.map((r) => ({ day: r.day, responses: num(r.responses), errors: num(r.errors) })),
    },
    content: {
      createdByType: createdByType.map((r) => ({ type: r.type, n: num(r.n) })),
      created: createdByType.reduce((s, r) => s + num(r.n), 0),
      submitted: rv('submit'), approved: rv('approve'), rejected: rv('reject'), changesRequested: rv('request_changes'), published: rv('publish'),
      medianHoursToApproval: median.h === null ? null : Math.round(num(median.h) * 10) / 10,
      nowByStatus: nowByStatus.map((r) => ({ status: r.status, n: num(r.n) })),
    },
    marketing: {
      planned: mkStatus.filter((r) => r.status !== 'cancelled').reduce((s, r) => s + num(r.n), 0),
      byStatus: mkStatus.map((r) => ({ status: r.status, n: num(r.n) })),
      byChannel: mkChannel.map((r) => ({ channel: r.channel, planned: num(r.planned), published: num(r.published) })),
      overdue: num(overdue.n),
    },
    catalog: { byKindStatus: catalog.map((r) => ({ kind: r.kind, status: r.status, n: num(r.n) })), textsGenerated: num(catalogTexts.n) },
    research: { runs: num(research.runs), completed: num(research.completed), trends: num(research.trends), sources: num(research.sources) },
    team: team.map((r) => ({ user: r.user!, actions: num(r.actions), aiRequests: num(r.ai_requests), contentsCreated: num(r.contents), approvals: num(r.approvals) }))
      .filter((t) => t.actions + t.aiRequests + t.contentsCreated + t.approvals > 0),
  };
}

/** Indicadores principais para comparar com o período anterior. */
export function headline(m: Metrics) {
  return {
    aiRequests: m.ai.requests,
    aiFailureRate: m.ai.requests ? Math.round((m.ai.failedRequests / m.ai.requests) * 1000) / 10 : null,
    tokens: m.ai.byProvider.reduce((s, p) => s + p.inputTokens + p.outputTokens, 0),
    costUsd: m.ai.costUsd,
    contentsCreated: m.content.created,
    approvals: m.content.approved,
    postsPublished: m.marketing.byStatus.find((s) => s.status === 'published')?.n ?? 0,
    researches: m.research.completed,
  };
}

export const SUMMARY_SYSTEM = [
  'Você escreve o resumo executivo de um relatório gerencial do InstitutoVet (instituição de educação em medicina veterinária) para a direção. Escreva em português do Brasil.',
  'REGRAS INEGOCIÁVEIS:',
  '1. Use SOMENTE os números do relatório fornecido (JSON). Não invente números, percentuais, metas, comparações com mercado ou tendências externas.',
  '2. Pode calcular proporções simples a partir dos números dados; se fizer, mostre de onde vem (ex.: "3 de 12").',
  '3. Não atribua causas como fato. Se levantar uma hipótese, escreva claramente que é hipótese.',
  '4. Se algo não tiver dados (zero ou ausente), diga isso em vez de supor.',
  '5. Custos: só os que vierem no JSON; se houver modelos sem preço cadastrado ou buscas na internet, avise que a estimativa está incompleta.',
  'Formato em Markdown: "## Destaques" (3 a 5 tópicos), "## Pontos de atenção" (até 4), "## Sugestões" (até 4, marcadas como sugestões).',
].join('\n');
