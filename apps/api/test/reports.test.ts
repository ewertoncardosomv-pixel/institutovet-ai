/**
 * Testes dos relatórios gerenciais (Etapa 9) contra PostgreSQL real, com dados conhecidos.
 * Período testado: março/2026 (no fuso de São Paulo).
 */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import type { FastifyInstance } from 'fastify';
import { loadConfig } from '../src/config.js';
import { createDb, type Db } from '../src/lib/db.js';
import { runMigrations } from '../src/lib/migrator.js';
import { buildServer } from '../src/server.js';
import { Orchestrator } from '../src/ai/orchestrator.js';
import { hashPassword } from '../src/lib/passwords.js';
import type { AIProvider, GenerateInput } from '../src/ai/types.js';
import { previousPeriod } from '../src/reports/metrics.js';

const DATABASE_URL = process.env.TEST_DATABASE_URL;
if (!DATABASE_URL) throw new Error('Defina TEST_DATABASE_URL para rodar os testes.');

class Stub implements AIProvider {
  readonly id = 'anthropic'; readonly label = 'Claude'; readonly vendor = 'T'; readonly defaultModel = 'm';
  calls: GenerateInput[] = [];
  isConfigured() { return true; }
  async generate(input: GenerateInput) { this.calls.push(input); return { text: '## Destaques\n- x', model: 'm', inputTokens: 1, outputTokens: 1 }; }
  async listModels() { return []; }
}
const ai = new Stub();

let db: Db;
let app: FastifyInstance;
const cookies: Record<string, string> = {};
const ids: Record<string, string> = {};
const call = (who: string, method: string, url: string, payload?: unknown) =>
  app.inject({ method: method as 'GET', url: `/api/reports${url}`, headers: { cookie: cookies[who]! }, payload: payload as object });

test('período anterior tem o mesmo tamanho e termina na véspera', () => {
  assert.deepEqual(previousPeriod({ from: '2026-03-01', to: '2026-03-31' }), { from: '2026-01-29', to: '2026-02-28' });
  assert.deepEqual(previousPeriod({ from: '2026-03-10', to: '2026-03-10' }), { from: '2026-03-09', to: '2026-03-09' });
});

before(async () => {
  db = createDb(DATABASE_URL);
  await db.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public;');
  await runMigrations(db, () => {});
  const config = loadConfig({ NODE_ENV: 'test', DATABASE_URL, JWT_SECRET: 'r'.repeat(40) } as NodeJS.ProcessEnv);
  const providers = new Map<string, AIProvider>([[ai.id, ai]]);
  app = await buildServer({ config, db, providers, orchestrator: new Orchestrator(db, providers) });
  const hash = await hashPassword('senha-teste-123');
  for (const [name, superadmin, perms] of [
    ['Ana', true, []], ['Bruno', false, ['reports.view']], ['Carla', false, []],
  ] as [string, boolean, string[]][]) {
    const { rows } = await db.query<{ id: string }>(`INSERT INTO users (name, email, password_hash, is_superadmin) VALUES ($1, $2, $3, $4) RETURNING id`, [name, `${name}@t.local`, hash, superadmin]);
    ids[name] = rows[0]!.id;
    for (const p of perms) await db.query('INSERT INTO user_permissions VALUES ($1, $2)', [rows[0]!.id, p]);
    const login = await app.inject({ method: 'POST', url: '/api/auth/login', payload: { email: `${name}@t.local`, password: 'senha-teste-123' } });
    cookies[name] = `ivai_session=${login.cookies.find((c) => c.name === 'ivai_session')!.value}`;
  }

  // --- IAs: 3 solicitações em março (1 falhou), 1 em fevereiro, 1 na virada (28/02 23h em SP = 01/03 02h UTC → fora de março).
  const req = async (mode: string, status: string, at: string) => (await db.query<{ id: string }>(
    `INSERT INTO ai_requests (user_id, mode, prompt, status, created_at) VALUES ($1, $2, 'x', $3, $4) RETURNING id`, [ids.Ana, mode, status, at])).rows[0]!.id;
  const r1 = await req('single', 'completed', '2026-03-05T15:00:00Z');
  const r2 = await req('research', 'completed', '2026-03-10T15:00:00Z');
  const r3 = await req('single', 'failed', '2026-03-31T23:00:00Z'); // 31/03 20h em SP → dentro
  const rFeb = await req('single', 'completed', '2026-02-10T15:00:00Z');
  const rEdge = await req('single', 'completed', '2026-03-01T02:00:00Z');
  const resp = (request: string, provider: string, model: string, inTok: number | null, outTok: number | null, at: string, error: string | null = null, queries: string[] | null = null) =>
    db.query(`INSERT INTO ai_responses (request_id, provider, model, input_tokens, output_tokens, latency_ms, error, queries, created_at)
              VALUES ($1, $2, $3, $4, $5, 1000, $6, $7, $8)`, [request, provider, model, inTok, outTok, error, queries, at]);
  await resp(r1, 'anthropic', 'claude-x', 1_000_000, 200_000, '2026-03-05T15:00:00Z');
  await resp(r2, 'anthropic', 'claude-x', 500_000, 100_000, '2026-03-10T15:00:00Z', null, ['a', 'b', 'c']);
  await resp(r2, 'openai', 'gpt-x', 2_000_000, 300_000, '2026-03-10T15:01:00Z', null, ['d']);
  await resp(r3, 'gemini', 'gem-x', null, null, '2026-03-31T23:00:00Z', 'Gemini (Google): limite de uso ou cota esgotada (HTTP 429).');
  await resp(rFeb, 'anthropic', 'claude-x', 9_000_000, 9_000_000, '2026-02-10T15:00:00Z');
  await resp(rEdge, 'anthropic', 'claude-x', 7_000_000, 7_000_000, '2026-03-01T02:00:00Z');
  await db.query(`INSERT INTO ai_model_prices (model, input_usd_per_mtok, output_usd_per_mtok) VALUES ('claude-x', 3, 15)`);
  await db.query(`UPDATE ai_requests SET report = $2 WHERE id = $1`, [r2, JSON.stringify({ tendencias: [{}, {}, {}], fontes: [{}, {}, {}, {}, {}] })]);

  // --- Conteúdo: 2 criados em março (Bruno), enviado 10h e aprovado 14h; outro recusado.
  const content = async (type: string, status: string, by: string) => (await db.query<{ id: string }>(
    `INSERT INTO content_items (type, status, title, created_by, created_at) VALUES ($1, $2, 't', $3, '2026-03-02T12:00:00Z') RETURNING id`, [type, status, by])).rows[0]!.id;
  const c1 = await content('article', 'approved', ids.Bruno!);
  const c2 = await content('social_post', 'rejected', ids.Bruno!);
  const review = (item: string, action: string, at: string, user: string) => db.query(
    `INSERT INTO content_reviews (item_id, action, from_status, to_status, version, user_id, created_at) VALUES ($1, $2, 'a', 'b', 1, $3, $4)`, [item, action, user, at]);
  await review(c1, 'submit', '2026-03-03T13:00:00Z', ids.Bruno!);
  await review(c1, 'request_changes', '2026-03-03T14:00:00Z', ids.Ana!);
  await review(c1, 'submit', '2026-03-03T15:00:00Z', ids.Bruno!);
  await review(c1, 'approve', '2026-03-03T17:00:00Z', ids.Ana!); // 4 h após o PRIMEIRO envio
  await review(c2, 'submit', '2026-03-04T13:00:00Z', ids.Bruno!);
  await review(c2, 'reject', '2026-03-04T14:00:00Z', ids.Ana!);

  // --- Marketing: 4 posts em março (1 publicado, 1 ideia atrasada, 1 cancelado, 1 pronto) e 1 em abril.
  for (const [ch, d, st] of [['instagram', '2026-03-05', 'published'], ['instagram', '2026-03-06', 'idea'], ['linkedin', '2026-03-07', 'cancelled'], ['linkedin', '2026-03-08', 'ready'], ['instagram', '2026-04-02', 'idea']]) {
    await db.query(`INSERT INTO marketing_posts (channel, planned_date, topic, status) VALUES ($1, $2, 'tema', $3)`, [ch, d, st]);
  }
  await db.query(`INSERT INTO catalog_items (kind, title, status) VALUES ('course', 'C1', 'active'), ('course', 'C2', 'draft'), ('ebook', 'E1', 'active')`);
  await db.query(`INSERT INTO audit_logs (user_id, action, created_at) VALUES ($1, 'x', '2026-03-03T12:00:00Z'), ($1, 'y', '2026-03-04T12:00:00Z')`, [ids.Ana]);
});

after(async () => {
  await app?.close();
  await db?.end();
});

test('permissões e validação do período', async () => {
  assert.equal((await call('Carla', 'GET', '/overview?from=2026-03-01&to=2026-03-31')).statusCode, 403);
  assert.equal((await call('Bruno', 'GET', '/overview?from=2026-03-31&to=2026-03-01')).statusCode, 400);
  assert.equal((await call('Bruno', 'GET', '/overview?from=2024-01-01&to=2026-03-01')).statusCode, 400);
  assert.equal((await call('Bruno', 'GET', '/overview?from=2026-02-30&to=2026-03-01')).statusCode, 400);
});

test('indicadores de março: IAs, custo só com preço, fuso de São Paulo', async () => {
  const res = await call('Bruno', 'GET', '/overview?from=2026-03-01&to=2026-03-31');
  assert.equal(res.statusCode, 200, res.body);
  const { metrics: m, headline: h, previous } = res.json();
  assert.equal(m.ai.requests, 3, 'a solicitação de 28/02 23h (SP) fica fora');
  assert.equal(m.ai.failedRequests, 1);
  assert.equal(h.aiFailureRate, 33.3);
  const claude = m.ai.byModel.find((x: { model: string }) => x.model === 'claude-x');
  assert.deepEqual([claude.inputTokens, claude.outputTokens], [1_500_000, 300_000]);
  assert.equal(claude.costUsd, 1.5 * 3 + 0.3 * 15); // 9 dólares
  const gpt = m.ai.byModel.find((x: { model: string }) => x.model === 'gpt-x');
  assert.equal(gpt.costUsd, null);
  assert.equal(m.ai.costUsd, 9);
  assert.deepEqual(m.ai.unpricedModels, ['gpt-x'], 'gem-x não teve tokens; gpt-x sim e está sem preço');
  assert.equal(m.ai.searches, 4);
  assert.equal(m.ai.byProvider.find((p: { provider: string }) => p.provider === 'anthropic').searches, 3);
  assert.match(m.ai.topErrors[0].error, /HTTP 429/);
  assert.equal(m.ai.daily.length, 31);
  assert.equal(m.ai.daily.find((d: { day: string }) => d.day === '2026-03-31').errors, 1);
  assert.equal(m.ai.daily.find((d: { day: string }) => d.day === '2026-03-01').responses, 0);
  assert.deepEqual(m.ai.byMode.map((x: { mode: string }) => x.mode).sort(), ['research', 'single']);
  // Período anterior (29/01 a 28/02) inclui fevereiro e a virada de 28/02 23h.
  assert.equal(previous.headline.aiRequests, 2);
  assert.equal(previous.headline.costUsd, (9 + 7) * 3 + (9 + 7) * 15);
});

test('indicadores de março: conteúdo, marketing, catálogo, pesquisas e equipe', async () => {
  const { metrics: m } = (await call('Ana', 'GET', '/overview?from=2026-03-01&to=2026-03-31')).json();
  assert.equal(m.content.created, 2);
  assert.deepEqual([m.content.submitted, m.content.approved, m.content.rejected, m.content.changesRequested], [3, 1, 1, 1]);
  assert.equal(m.content.medianHoursToApproval, 4, 'conta desde o primeiro envio');
  assert.equal(m.marketing.planned, 3, 'cancelado não conta como planejado');
  assert.equal(m.marketing.overdue, 2, 'a ideia de 06/03 e o pronto de 08/03 já passaram e não foram publicados');
  assert.deepEqual(m.marketing.byChannel.find((c: { channel: string }) => c.channel === 'instagram'), { channel: 'instagram', planned: 2, published: 1 });
  assert.equal(m.catalog.byKindStatus.length, 3);
  assert.deepEqual(m.research, { runs: 1, completed: 1, trends: 3, sources: 5 });
  const ana = m.team.find((t: { user: string }) => t.user === 'Ana');
  assert.deepEqual([ana.actions, ana.aiRequests, ana.approvals], [2, 3, 1]);
  assert.equal(m.team.find((t: { user: string }) => t.user === 'Bruno').contentsCreated, 2);
  assert.equal(m.team.find((t: { user: string }) => t.user === 'Carla'), undefined, 'quem não fez nada não aparece');
});

test('preços: lista modelos usados, só quem gerencia IAs altera, auditado', async () => {
  const list = (await call('Bruno', 'GET', '/prices')).json().prices;
  assert.deepEqual(list.map((p: { model: string }) => p.model), ['claude-x', 'gem-x', 'gpt-x']);
  assert.equal(list.find((p: { model: string }) => p.model === 'claude-x').input_usd_per_mtok, 3);
  const body = { prices: [{ model: 'gpt-x', input_usd_per_mtok: 2, output_usd_per_mtok: 8, source_note: 'tabela oficial' }, { model: 'claude-x', input_usd_per_mtok: 3, output_usd_per_mtok: 15 }] };
  assert.equal((await call('Bruno', 'PUT', '/prices', body)).statusCode, 403);
  assert.equal((await call('Ana', 'PUT', '/prices', { prices: [{ model: 'x', input_usd_per_mtok: -1, output_usd_per_mtok: 1 }] })).statusCode, 400);
  const ok = await call('Ana', 'PUT', '/prices', body);
  assert.deepEqual(ok.json().changed, ['gpt-x'], 'preço igual não conta como mudança');
  const m = (await call('Bruno', 'GET', '/overview?from=2026-03-01&to=2026-03-31')).json().metrics;
  assert.equal(m.ai.costUsd, 9 + 2 * 2 + 0.3 * 8);
  assert.deepEqual(m.ai.unpricedModels, []);
  const removed = await call('Ana', 'PUT', '/prices', { prices: [{ model: 'gpt-x', input_usd_per_mtok: null, output_usd_per_mtok: null }] });
  assert.deepEqual(removed.json().changed, ['gpt-x (removido)']);
  const logs = (await db.query(`SELECT details FROM audit_logs WHERE action = 'reports.prices_updated' ORDER BY id`)).rows;
  assert.equal(logs.length, 2);
});

test('resumo executivo: a IA recebe só os números do relatório e fica no histórico', async () => {
  ai.calls = [];
  assert.equal((await call('Bruno', 'POST', '/summary', { from: '2026-03-01', to: '2026-03-31', provider: 'anthropic' })).statusCode, 403, 'precisa também usar IA');
  const res = await call('Ana', 'POST', '/summary', { from: '2026-03-01', to: '2026-03-31', provider: 'anthropic' });
  assert.equal(res.statusCode, 200, res.body);
  assert.match(res.json().text, /Destaques/);
  const prompt = ai.calls[0]!.prompt;
  const data = JSON.parse(prompt.slice(prompt.indexOf('{')));
  assert.equal(data.principais.aiRequests, 3);
  assert.equal(data.principais_periodo_anterior.aiRequests, 2);
  assert.equal(data.detalhes.ai.daily, undefined, 'a série diária não vai (é longa e não ajuda o resumo)');
  assert.match(ai.calls[0]!.system!, /SOMENTE os números/);
  const hist = (await db.query(`SELECT title FROM ai_requests WHERE id = $1`, [res.json().requestId])).rows[0];
  assert.equal(hist.title, 'Resumo executivo 2026-03-01 a 2026-03-31');
});
