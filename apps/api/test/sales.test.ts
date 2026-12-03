/**
 * Etapa 12: importação de vendas da Hotmart e indicadores comerciais.
 * A Hotmart é simulada (fetch falso); os valores abaixo são só dados de teste.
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
import { parseSale } from '../src/integrations/hotmart.js';
import { buyerKey } from '../src/sales/import.js';

const DATABASE_URL = process.env.TEST_DATABASE_URL;
if (!DATABASE_URL) throw new Error('Defina TEST_DATABASE_URL para rodar os testes.');

// Datas em ms (UTC). 2026-03-10 12:00 e 2026-04-05 12:00 em São Paulo = 15:00 UTC.
const MAR10 = Date.UTC(2026, 2, 10, 15);
const APR05 = Date.UTC(2026, 3, 5, 15);
const FEB01 = Date.UTC(2026, 1, 1, 15);

const sale = (tx: string, status: string, value: number, date: number, email: string, extra: Record<string, unknown> = {}) => ({
  product: { id: tx.startsWith('B') ? 2002 : 1001, name: tx.startsWith('B') ? 'Livro Teste B' : 'Curso Teste A' },
  buyer: { name: 'Pessoa', email, ucode: 'u' },
  producer: { name: 'Prod', ucode: 'p' },
  purchase: {
    transaction: tx, order_date: date - 1000, approved_date: ['APPROVED', 'COMPLETE', 'REFUNDED'].includes(status) ? date : null, status,
    price: { value, currency_code: 'BRL' }, payment: { type: 'CREDIT_CARD', installments_number: 3, method: 'x' },
    tracking: { source: 'SITE', source_sck: 'instagram' }, offer: { code: 'off1' }, hotmart_fee: { total: value * 0.1 },
    is_subscription: false, recurrency_number: 1, commission_as: 'PRODUCER', ...extra,
  },
});

let refundA2 = false;  // na 2ª importação, A2 vira REFUNDED
function hotmartData(): Record<string, unknown[]> {
  return {
    APPROVED: [
      sale('A1', 'APPROVED', 500, MAR10, 'Maria@x.com'),
      ...(refundA2 ? [] : [sale('A2', 'APPROVED', 500, MAR10, 'joao@x.com')]),
      sale('B1', 'APPROVED', 100, APR05, 'maria@x.com', { tracking: { source: '', source_sck: '' } }),
    ],
    COMPLETE: [sale('A0', 'COMPLETE', 450, FEB01, 'maria@x.com')],
    REFUNDED: refundA2 ? [sale('A2', 'REFUNDED', 500, MAR10, 'joao@x.com')] : [],
    WAITING_PAYMENT: [sale('A3', 'WAITING_PAYMENT', 500, MAR10, 'ana@x.com')],
    EXPIRED: [sale('B2', 'EXPIRED', 100, APR05, 'ana@x.com'), { purchase: { status: 'EXPIRED' } }],
  };
}

const calls: string[] = [];
const fakeFetch = (async (input: string | URL | Request) => {
  const u = new URL(String(input));
  calls.push(u.pathname + u.search);
  if (u.hostname === 'api-sec-vlc.hotmart.com') return Response.json({ access_token: 'tok', expires_in: 3600 });
  if (u.pathname === '/payments/api/v1/sales/history') {
    const status = u.searchParams.get('transaction_status') ?? '';
    const start = Number(u.searchParams.get('start_date')); const end = Number(u.searchParams.get('end_date'));
    const all = (hotmartData()[status] ?? []).filter((it) => {
      const p = (it as { purchase: { approved_date?: number; order_date?: number } }).purchase;
      const d = p.approved_date ?? p.order_date;
      return d === undefined || (d >= start && d <= end);
    });
    // Páginas de 2 itens para testar o cursor.
    const page = Number(u.searchParams.get('page_token') ?? '0');
    const items = all.slice(page * 2, page * 2 + 2);
    return Response.json({ items, page_info: { total_results: all.length, ...(all.length > (page + 1) * 2 ? { next_page_token: String(page + 1) } : {}) } });
  }
  return new Response('não encontrado', { status: 404 });
}) as typeof fetch;

class Stub implements AIProvider {
  readonly id = 'anthropic'; readonly label = 'Claude'; readonly vendor = 'T'; readonly defaultModel = 'm';
  calls: GenerateInput[] = [];
  isConfigured() { return true; }
  async generate(input: GenerateInput) { this.calls.push(input); return { text: 'Análise de teste.', model: 'm', inputTokens: 1, outputTokens: 1 }; }
  async listModels() { return []; }
}
const ai = new Stub();
let db: Db;
let app: FastifyInstance;
const cookies: Record<string, string> = {};
const call = (who: string, method: string, url: string, payload?: unknown) =>
  app.inject({ method: method as 'GET', url: `/api/sales${url}`, headers: { cookie: cookies[who]! }, payload: payload as object });

async function waitImport(id: string) {
  for (let i = 0; i < 100; i++) {
    const r = (await call('admin', 'GET', `/imports/${id}`)).json().import;
    if (r.status !== 'running') return r;
    await new Promise((res) => setTimeout(res, 20));
  }
  throw new Error('importação não terminou');
}

before(async () => {
  db = createDb(DATABASE_URL);
  await db.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public;');
  await runMigrations(db, () => {});
  const config = loadConfig({
    NODE_ENV: 'test', DATABASE_URL, JWT_SECRET: 's'.repeat(40), HOTMART_CLIENT_ID: 'id', HOTMART_CLIENT_SECRET: 'sec', HOTMART_BASIC: 'Basic abc',
  } as NodeJS.ProcessEnv);
  const providers = new Map<string, AIProvider>([[ai.id, ai]]);
  app = await buildServer({ config, db, providers, orchestrator: new Orchestrator(db, providers), fetchFn: fakeFetch });
  const hash = await hashPassword('senha-teste-123');
  for (const [name, superadmin, perms] of [
    ['admin', true, []], ['comercial', false, ['sales.view']], ['leitor', false, []],
  ] as [string, boolean, string[]][]) {
    const { rows } = await db.query<{ id: string }>(`INSERT INTO users (name, email, password_hash, is_superadmin) VALUES ($1, $2, $3, $4) RETURNING id`, [name, `${name}@t.local`, hash, superadmin]);
    for (const p of perms) await db.query('INSERT INTO user_permissions VALUES ($1, $2)', [rows[0]!.id, p]);
    const login = await app.inject({ method: 'POST', url: '/api/auth/login', payload: { email: `${name}@t.local`, password: 'senha-teste-123' } });
    cookies[name] = `ivai_session=${login.cookies.find((c) => c.name === 'ivai_session')!.value}`;
  }
});

after(async () => {
  await app?.close();
  await db?.end();
});

test('parseSale normaliza a venda; sem transação é ignorada', () => {
  const s = parseSale(sale('A1', 'APPROVED', 500, MAR10, ' Maria@X.com '))!;
  assert.equal(s.transaction, 'A1');
  assert.equal(s.productId, 1001);
  assert.equal(s.priceValue, 500);
  assert.equal(s.approvedDate?.getTime(), MAR10);
  assert.equal(s.sourceSck, 'instagram');
  assert.equal(s.buyerEmail, 'maria@x.com');
  assert.equal(parseSale({ purchase: { status: 'APPROVED' } }), null);
  assert.equal(buyerKey('Maria@x.com', 'k'), buyerKey(' maria@x.com', 'k'));
  assert.notEqual(buyerKey('maria@x.com', 'k'), buyerKey('maria@x.com', 'outro'));
  assert.equal(buyerKey('', 'k'), null);
});

test('importação: permissões, validação e leitura de todos os status com paginação', async () => {
  assert.equal((await call('comercial', 'POST', '/import', { from: '2026-01-01', to: '2026-06-30' })).statusCode, 403);
  assert.equal((await call('leitor', 'GET', '/overview?from=2026-03-01&to=2026-03-31')).statusCode, 403);
  assert.equal((await call('admin', 'POST', '/import', { from: '2026-06-30', to: '2026-01-01' })).statusCode, 400);
  assert.equal((await call('admin', 'POST', '/import', { from: '2020-01-01', to: '2026-01-01' })).statusCode, 400);
  const res = await call('admin', 'POST', '/import', { from: '2026-01-01', to: '2026-06-30' });
  assert.equal(res.statusCode, 202, res.body);
  const imp = await waitImport(res.json().import.id);
  assert.equal(imp.status, 'completed', imp.error);
  assert.equal(imp.inserted, 6);
  assert.equal(imp.updated, 0);
  assert.match(imp.error, /1 item/);   // a venda sem número de transação
  // 17 status; APPROVED tem 3 vendas = 2 páginas.
  const history = calls.filter((c) => c.startsWith('/payments/api/v1/sales/history'));
  assert.equal(history.length, 18);
  assert.ok(history.some((c) => c.includes('page_token=1')));
  // Nada de dados pessoais do comprador no banco.
  const dump = JSON.stringify((await db.query('SELECT * FROM hotmart_sales')).rows);
  assert.ok(!/maria|joao|ana|Pessoa/i.test(dump), 'não guarda nome nem e-mail');
});

test('reimportar atualiza o status (venda reembolsada) sem duplicar', async () => {
  refundA2 = true;
  const res = await call('admin', 'POST', '/import', { from: '2026-03-01', to: '2026-03-31' });
  const imp = await waitImport(res.json().import.id);
  assert.equal(imp.status, 'completed', imp.error);
  assert.equal(imp.inserted, 0);
  const { rows } = await db.query(`SELECT status FROM hotmart_sales WHERE transaction = 'A2'`);
  assert.equal(rows[0].status, 'REFUNDED');
  assert.equal((await db.query('SELECT count(*)::int AS n FROM hotmart_sales')).rows[0].n, 6);
});

test('indicadores comerciais do período', async () => {
  const r = await call('comercial', 'GET', '/overview?from=2026-03-01&to=2026-04-30');
  assert.equal(r.statusCode, 200, r.body);
  const { metrics: m, previous } = r.json();
  assert.equal(m.currency, 'BRL');
  assert.equal(m.headline.paid, 2);            // A1 e B1 (A2 foi reembolsada)
  assert.equal(m.headline.revenue, 600);
  assert.equal(m.headline.avgTicket, 300);
  assert.equal(m.headline.hotmartFees, 60);
  assert.equal(m.headline.refunded, 1);
  assert.equal(m.headline.refundRate, 33.3);
  assert.equal(m.headline.pending, 1);
  assert.equal(m.headline.lost, 1);
  assert.equal(m.headline.buyers, 1);           // maria comprou A1 e B1
  assert.equal(m.headline.returningBuyers, 1);  // maria já tinha comprado A0 em fevereiro
  assert.deepEqual(m.byMonth.map((x: { month: string }) => x.month), ['2026-03', '2026-04']);
  const a = m.byProduct.find((p: { productId: number }) => p.productId === 1001);
  assert.equal(a.paid, 1); assert.equal(a.refunded, 1); assert.equal(a.refundRate, 50);
  assert.deepEqual(m.bySource.map((s: { source: string }) => s.source).sort(), ['(sem origem informada)', 'instagram']);
  assert.equal(previous.headline.paid, 1);      // A0 em fevereiro
  assert.equal(r.json().imports.length, 2);
});

test('ligar produto da Hotmart ao catálogo', async () => {
  const { rows } = await db.query(`INSERT INTO catalog_items (kind, title) VALUES ('course', 'Curso A do catálogo') RETURNING id`);
  assert.equal((await call('comercial', 'PUT', '/products/1001/catalog', { catalogItemId: rows[0].id })).statusCode, 403);
  assert.equal((await call('admin', 'PUT', '/products/999/catalog', { catalogItemId: rows[0].id })).statusCode, 404);
  assert.equal((await call('admin', 'PUT', '/products/1001/catalog', { catalogItemId: rows[0].id })).statusCode, 200);
  const m = (await call('admin', 'GET', '/overview?from=2026-03-01&to=2026-04-30')).json().metrics;
  assert.equal(m.byProduct.find((p: { productId: number }) => p.productId === 1001).catalogTitle, 'Curso A do catálogo');
  assert.equal((await call('admin', 'PUT', '/products/1001/catalog', { catalogItemId: null })).statusCode, 200);
});

test('análise com IA usa só os números do relatório', async () => {
  assert.equal((await call('comercial', 'POST', '/summary', { from: '2026-03-01', to: '2026-04-30', provider: 'anthropic' })).statusCode, 403);
  const r = await call('admin', 'POST', '/summary', { from: '2026-03-01', to: '2026-04-30', provider: 'anthropic' });
  assert.equal(r.statusCode, 200, r.body);
  assert.equal(r.json().text, 'Análise de teste.');
  const prompt = ai.calls.at(-1)!.prompt;
  assert.match(prompt, /"revenue": 600/);
  assert.ok(!/maria|joao/i.test(prompt));
});

test('importação que ficou "em andamento" por desligamento é marcada como interrompida', async () => {
  await db.query(`INSERT INTO sales_imports (date_from, date_to, status) VALUES ('2026-01-01', '2026-01-31', 'running')`);
  const config = loadConfig({ NODE_ENV: 'test', DATABASE_URL, JWT_SECRET: 's'.repeat(40) } as NodeJS.ProcessEnv);
  const providers = new Map<string, AIProvider>();
  const app2 = await buildServer({ config, db, providers, orchestrator: new Orchestrator(db, providers), fetchFn: fakeFetch });
  await app2.ready();
  await app2.close();
  const { rows } = await db.query(`SELECT status, error FROM sales_imports WHERE date_to = '2026-01-31'`);
  assert.equal(rows[0].status, 'failed');
  assert.match(rows[0].error, /Interrompida/);
});
