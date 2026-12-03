/**
 * Testes das integrações (Etapa 10): Hotmart e Cloudflare Pages, com respostas simuladas das APIs.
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
import { HotmartClient } from '../src/integrations/hotmart.js';
import { mapProject } from '../src/integrations/cloudflare.js';
import { describeShape } from '../src/integrations/http.js';

const DATABASE_URL = process.env.TEST_DATABASE_URL;
if (!DATABASE_URL) throw new Error('Defina TEST_DATABASE_URL para rodar os testes.');

interface Call { url: string; init: RequestInit }
type Responder = (url: string, init: RequestInit) => { status: number; body: unknown } | Promise<never>;

function fakeFetch(responder: Responder) {
  const calls: Call[] = [];
  const fn = (async (input: string | URL | Request, init: RequestInit = {}) => {
    const url = String(input);
    calls.push({ url, init });
    const r = await responder(url, init);
    return new Response(r.body === undefined ? '' : JSON.stringify(r.body), { status: r.status, headers: { 'content-type': 'application/json' } });
  }) as typeof fetch;
  return { fn, calls };
}

const SALE = {
  items: [{ product: { id: 1234567, name: 'Livro X' }, buyer: { name: 'Fulano', email: 'fulano@exemplo.com' }, purchase: { price: { value: 197, currency_code: 'BRL' }, status: 'APPROVED' } }],
  page_info: { total_results: 42, next_page_token: 'abc', results_per_page: 1 },
};

test('describeShape mostra só a estrutura, nunca os valores', () => {
  const shape = JSON.stringify(describeShape(SALE));
  assert.doesNotMatch(shape, /Fulano|fulano@|197|Livro X/);
  assert.match(shape, /"email":"string"/);
  assert.match(shape, /"value":"number"/);
});

test('Hotmart: autentica com Basic + client_credentials, usa o token e reaproveita enquanto vale', async () => {
  const { fn, calls } = fakeFetch((url) => url.includes('/security/oauth/token')
    ? { status: 200, body: { access_token: 'tok-1', expires_in: 3600 } }
    : { status: 200, body: SALE });
  const client = new HotmartClient({ clientId: ' id ', clientSecret: 'sec', basic: 'Basic QkFTSUM=' }, fn);
  const r = await client.test();
  assert.match(r.message, /42 venda\(s\)/);
  assert.doesNotMatch(JSON.stringify(r.details), /Fulano|fulano@|197/);
  const auth = calls[0]!;
  assert.match(auth.url, /^https:\/\/api-sec-vlc\.hotmart\.com\/security\/oauth\/token\?grant_type=client_credentials&client_id=id&client_secret=sec$/);
  assert.equal((auth.init.headers as Record<string, string>).Authorization, 'Basic QkFTSUM=', 'não duplica o prefixo Basic');
  assert.equal(auth.init.method, 'POST');
  assert.equal(calls[1]!.url, 'https://developers.hotmart.com/payments/api/v1/sales/history?max_results=1');
  assert.equal((calls[1]!.init.headers as Record<string, string>).Authorization, 'Bearer tok-1');
  await client.get('/payments/api/v1/sales/history');
  assert.equal(calls.filter((c) => c.url.includes('oauth')).length, 1, 'token reaproveitado');
});

test('Hotmart: credencial recusada vira mensagem clara, sem a chave', async () => {
  const { fn } = fakeFetch(() => ({ status: 401, body: { error: 'invalid_client', error_description: 'Bad credentials' } }));
  await assert.rejects(new HotmartClient({ clientId: 'id', clientSecret: 'segredo-123', basic: 'b' }, fn).test(), (e: Error) => {
    assert.match(e.message, /credenciais recusadas \(HTTP 401\).*Bad credentials/);
    assert.doesNotMatch(e.message, /segredo-123/);
    return true;
  });
});

test('Cloudflare: projeto com GitHub e projeto de envio direto', () => {
  const gh = mapProject({
    name: 'institutovet-site', subdomain: 'institutovet-site.pages.dev', domains: ['institutovet-site.pages.dev'], production_branch: 'main',
    source: { type: 'github', config: { owner: 'org', repo_name: 'site', production_branch: 'main' } },
    latest_deployment: { url: 'https://abc.institutovet-site.pages.dev', created_on: '2026-11-10T10:00:00Z', deployment_trigger: { type: 'github:push', metadata: { branch: 'main', commit_message: 'ajuste' } } },
  });
  assert.deepEqual(gh.source, { type: 'github', owner: 'org', repo: 'site', branch: 'main' });
  assert.equal(gh.latestDeployment?.trigger, 'github:push');
  const direct = mapProject({ name: 'outro', latest_deployment: { url: 'https://x.pages.dev', deployment_trigger: { type: 'ad_hoc', metadata: {} } } });
  assert.equal(direct.source, null);
  assert.equal(direct.latestDeployment?.trigger, 'ad_hoc');
});

// ---------------------------------------------------------------- rotas

let db: Db;
let app: FastifyInstance;
const cookies: Record<string, string> = {};
let responder: Responder = () => ({ status: 500, body: {} });
const fake = fakeFetch((url, init) => responder(url, init));
const ACCOUNT = '0123456789abcdef0123456789abcdef';

async function start(env: Record<string, string>) {
  await app?.close();
  const config = loadConfig({ NODE_ENV: 'test', DATABASE_URL, JWT_SECRET: 'i'.repeat(40), ...env } as NodeJS.ProcessEnv);
  app = await buildServer({ config, db, providers: new Map(), orchestrator: new Orchestrator(db, new Map()), fetchFn: fake.fn });
  for (const name of ['admin', 'leitor']) {
    const login = await app.inject({ method: 'POST', url: '/api/auth/login', payload: { email: `${name}@t.local`, password: 'senha-teste-123' } });
    cookies[name] = `ivai_session=${login.cookies.find((c) => c.name === 'ivai_session')!.value}`;
  }
}
const call = (who: string, method: string, url: string) => app.inject({ method: method as 'GET', url: `/api/integrations${url}`, headers: { cookie: cookies[who]! } });

before(async () => {
  db = createDb(DATABASE_URL);
  await db.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public;');
  await runMigrations(db, () => {});
  const hash = await hashPassword('senha-teste-123');
  await db.query(`INSERT INTO users (name, email, password_hash, is_superadmin) VALUES ('admin', 'admin@t.local', $1, true), ('leitor', 'leitor@t.local', $1, false)`, [hash]);
  await start({});
});

after(async () => {
  await app?.close();
  await db?.end();
});

test('sem credenciais: aparece como não configurada e o teste explica o que falta', async () => {
  assert.equal((await call('leitor', 'GET', '/')).statusCode, 403);
  const list = (await call('admin', 'GET', '/')).json().integrations;
  assert.deepEqual(list.map((i: { name: string; configured: boolean }) => [i.name, i.configured]), [['hotmart', false], ['cloudflare', false], ['buffer', false]]);
  const r = await call('admin', 'POST', '/hotmart/test');
  assert.equal(r.statusCode, 400);
  assert.match(r.json().error, /HOTMART_CLIENT_ID/);
  const b = await call('admin', 'POST', '/buffer/test');
  assert.equal(b.statusCode, 400);
  assert.match(b.json().error, /BUFFER_API_KEY/);
});

test('Cloudflare configurado: lista projetos (com paginação), grava o teste e audita', async () => {
  await start({ CLOUDFLARE_API_TOKEN: 'cf-token', CLOUDFLARE_ACCOUNT_ID: ACCOUNT });
  responder = (url) => {
    const page = Number(new URL(url).searchParams.get('page'));
    return { status: 200, body: { success: true, result_info: { total_pages: 2 }, result: page === 1
      ? [{ name: 'institutovet-site', subdomain: 'institutovet-site.pages.dev', source: { type: 'github', config: { owner: 'org', repo_name: 'institutovet-site' } } }]
      : [{ name: 'rascunho' }] } };
  };
  fake.calls.length = 0;
  const r = await call('admin', 'POST', '/cloudflare/test');
  assert.equal(r.statusCode, 200);
  const t = r.json().test;
  assert.equal(t.ok, true);
  assert.match(t.message, /2 projeto\(s\).*institutovet-site: repositório github org\/institutovet-site; rascunho: envio direto/);
  assert.equal(fake.calls[0]!.url, `https://api.cloudflare.com/client/v4/accounts/${ACCOUNT}/pages/projects?page=1&per_page=10`);
  assert.equal((fake.calls[0]!.init.headers as Record<string, string>).Authorization, 'Bearer cf-token');
  assert.equal(fake.calls.length, 2);
  const list = (await call('admin', 'GET', '/')).json().integrations;
  assert.equal(list[1].lastTest.details.projects[0].source.repo, 'institutovet-site');
  const log = (await db.query(`SELECT details FROM audit_logs WHERE action = 'integration.tested' ORDER BY id DESC LIMIT 1`)).rows[0];
  assert.equal(log.details.integration, 'cloudflare');
});

test('Cloudflare: ID de conta inválido e token recusado são registrados como falha', async () => {
  await start({ CLOUDFLARE_API_TOKEN: 'cf-token', CLOUDFLARE_ACCOUNT_ID: 'meu-email@x.com' });
  let t = (await call('admin', 'POST', '/cloudflare/test')).json().test;
  assert.equal(t.ok, false);
  assert.match(t.message, /32 caracteres/);
  await start({ CLOUDFLARE_API_TOKEN: 'cf-token', CLOUDFLARE_ACCOUNT_ID: ACCOUNT });
  responder = () => ({ status: 403, body: { success: false, errors: [{ code: 10000, message: 'Authentication error' }] } });
  t = (await call('admin', 'POST', '/cloudflare/test')).json().test;
  assert.equal(t.ok, false);
  assert.match(t.message, /credenciais recusadas \(HTTP 403\).*Authentication error/);
  responder = () => new Promise((_, reject) => reject(Object.assign(new Error('getaddrinfo ENOTFOUND'), { name: 'TypeError' })));
  t = (await call('admin', 'POST', '/cloudflare/test')).json().test;
  assert.match(t.message, /não foi possível conectar/);
});

test('Hotmart configurada: teste grava só a estrutura dos dados', async () => {
  await start({ HOTMART_CLIENT_ID: 'id', HOTMART_CLIENT_SECRET: 'sec', HOTMART_BASIC: 'b64' });
  responder = (url) => (url.includes('oauth') ? { status: 200, body: { access_token: 't', expires_in: 100 } } : { status: 200, body: SALE });
  const t = (await call('admin', 'POST', '/hotmart/test')).json().test;
  assert.equal(t.ok, true);
  const saved = (await db.query(`SELECT details FROM integration_tests WHERE integration = 'hotmart' ORDER BY id DESC LIMIT 1`)).rows[0];
  assert.doesNotMatch(JSON.stringify(saved.details), /Fulano|fulano@/);
  assert.equal(saved.details.salesShape.page_info.total_results, 'number');
});
