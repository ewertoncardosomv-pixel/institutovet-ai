/**
 * Testes de integração contra um PostgreSQL real.
 * Rodar:  TEST_DATABASE_URL=postgres://... npm test
 * ATENÇÃO: o banco de teste é apagado a cada execução — nunca aponte para o banco de produção.
 *
 * As IAs aqui são "dublês" de teste (StubProvider), para validar o fluxo do sistema
 * (histórico, erros, permissões) sem gastar chamadas pagas. As conexões reais com
 * OpenAI/Gemini/Claude são validadas pelo botão "Testar conexão" do painel.
 */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import type { FastifyInstance } from 'fastify';
import { loadConfig } from '../src/config.js';
import { createDb, type Db } from '../src/lib/db.js';
import { runMigrations } from '../src/lib/migrator.js';
import { buildServer } from '../src/server.js';
import { Orchestrator } from '../src/ai/orchestrator.js';
import { createProviderRegistry, type ProviderRegistry } from '../src/ai/registry.js';
import { hashPassword } from '../src/lib/passwords.js';
import type { AIProvider, GenerateInput, GenerateResult } from '../src/ai/types.js';

const DATABASE_URL = process.env.TEST_DATABASE_URL;
if (!DATABASE_URL) throw new Error('Defina TEST_DATABASE_URL para rodar os testes.');

class StubProvider implements AIProvider {
  readonly vendor = 'Teste';
  calls: GenerateInput[] = [];
  constructor(readonly id: string, readonly label: string, readonly defaultModel: string,
              private behavior: 'ok' | 'fail' | 'unconfigured') {}
  isConfigured() { return this.behavior !== 'unconfigured'; }
  async generate(input: GenerateInput): Promise<GenerateResult> {
    this.calls.push(input);
    if (this.behavior === 'fail') throw Object.assign(new Error('bad key'), { status: 401 });
    return { text: `eco: ${input.prompt}`, model: input.model || this.defaultModel, inputTokens: 5, outputTokens: 3 };
  }
  async listModels() { return ['stub-a', 'stub-b']; }
}

let db: Db;
let app: FastifyInstance;
let providers: ProviderRegistry;
const config = loadConfig({
  NODE_ENV: 'test', DATABASE_URL, JWT_SECRET: 'x'.repeat(40),
  OPENAI_API_KEY: '', GEMINI_API_KEY: '', ANTHROPIC_API_KEY: '',
} as NodeJS.ProcessEnv);

const ADMIN = { email: 'admin@teste.local', password: 'senha-admin-123' };
const EDITOR = { email: 'editor@teste.local', password: 'senha-editor-123' };

const sessions = new Map<string, string>();
async function login(creds: { email: string; password: string }): Promise<string> {
  const cached = sessions.get(creds.email);
  if (cached) return cached;
  const res = await app.inject({ method: 'POST', url: '/api/auth/login', payload: creds });
  assert.equal(res.statusCode, 200, res.body);
  const cookie = res.cookies.find((c) => c.name === 'ivai_session');
  assert.ok(cookie, 'cookie de sessão não veio');
  assert.equal(cookie.httpOnly, true);
  const value = `ivai_session=${cookie.value}`;
  sessions.set(creds.email, value);
  return value;
}

before(async () => {
  db = createDb(DATABASE_URL);
  await db.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public;');
  await runMigrations(db, () => {});
  providers = new Map<string, AIProvider>([
    ['ok', new StubProvider('ok', 'IA Teste OK', 'modelo-ok', 'ok')],
    ['fail', new StubProvider('fail', 'IA Teste Falha', 'modelo-fail', 'fail')],
    ['off', new StubProvider('off', 'IA Sem Chave', 'modelo-off', 'unconfigured')],
  ]);
  app = await buildServer({ config, db, providers, orchestrator: new Orchestrator(db, providers) });
  await db.query(
    `INSERT INTO users (name, email, password_hash, is_superadmin) VALUES ('Admin', $1, $2, true)`,
    [ADMIN.email, await hashPassword(ADMIN.password)],
  );
});

after(async () => {
  await app.close();
  await db.end();
});

test('migrações são idempotentes', async () => {
  const applied = await runMigrations(db, () => {});
  assert.deepEqual(applied, []);
});

test('health responde com o banco ok', async () => {
  const res = await app.inject({ url: '/api/health' });
  assert.equal(res.statusCode, 200);
  assert.equal(res.json().database, 'ok');
});

test('login: senha errada é recusada e registrada na auditoria', async () => {
  const res = await app.inject({ method: 'POST', url: '/api/auth/login', payload: { email: ADMIN.email, password: 'errada-errada' } });
  assert.equal(res.statusCode, 401);
  const { rows } = await db.query(`SELECT 1 FROM audit_logs WHERE action = 'auth.login_failed'`);
  assert.equal(rows.length, 1);
});

test('login: bloqueia após 10 tentativas na mesma conta, sem afetar outras', async () => {
  const target = { email: 'alvo@teste.local', password: 'qualquer-coisa' };
  const codes: number[] = [];
  for (let i = 0; i < 11; i++) {
    codes.push((await app.inject({ method: 'POST', url: '/api/auth/login', payload: target })).statusCode);
  }
  assert.deepEqual(codes.slice(0, 10), Array(10).fill(401));
  assert.equal(codes[10], 429);
  await login(ADMIN); // outra conta continua entrando normalmente
});

test('rotas protegidas exigem sessão', async () => {
  for (const url of ['/api/auth/me', '/api/users', '/api/ai/providers', '/api/audit', '/api/dashboard/summary']) {
    const res = await app.inject({ url });
    assert.equal(res.statusCode, 401, url);
  }
});

test('superadmin entra e recebe todas as permissões', async () => {
  const cookie = await login(ADMIN);
  const res = await app.inject({ url: '/api/auth/me', headers: { cookie } });
  assert.equal(res.statusCode, 200);
  const user = res.json().user;
  assert.equal(user.isSuperadmin, true);
  assert.ok(user.permissions.includes('users.manage'));
});

test('cria usuário com permissões individuais e aplica restrições', async () => {
  const admin = await login(ADMIN);
  const created = await app.inject({
    method: 'POST', url: '/api/users', headers: { cookie: admin },
    payload: { name: 'Editor', email: EDITOR.email, password: EDITOR.password, permissions: ['ai.use'] },
  });
  assert.equal(created.statusCode, 201, created.body);
  assert.deepEqual(created.json().user.permissions, ['ai.use']);

  const bad = await app.inject({
    method: 'POST', url: '/api/users', headers: { cookie: admin },
    payload: { name: 'X', email: 'x@teste.local', password: 'curta', permissions: ['inexistente'] },
  });
  assert.equal(bad.statusCode, 400);

  const editor = await login(EDITOR);
  const forbidden = await app.inject({ url: '/api/users', headers: { cookie: editor } });
  assert.equal(forbidden.statusCode, 403);
  const auditForbidden = await app.inject({ url: '/api/audit', headers: { cookie: editor } });
  assert.equal(auditForbidden.statusCode, 403);
});

test('não permite ficar sem superadministrador nem se autodesativar', async () => {
  const admin = await login(ADMIN);
  const me = (await app.inject({ url: '/api/auth/me', headers: { cookie: admin } })).json().user;
  const res = await app.inject({ method: 'PATCH', url: `/api/users/${me.id}`, headers: { cookie: admin }, payload: { isActive: false } });
  assert.equal(res.statusCode, 400);
});

test('IA sem chave aparece como não configurada e recusa solicitações', async () => {
  const admin = await login(ADMIN);
  const list = (await app.inject({ url: '/api/ai/providers', headers: { cookie: admin } })).json().providers;
  assert.equal(list.find((p: { id: string }) => p.id === 'off').configured, false);
  const res = await app.inject({ method: 'POST', url: '/api/ai/requests', headers: { cookie: admin }, payload: { provider: 'off', prompt: 'oi' } });
  assert.equal(res.statusCode, 400);
});

test('solicitação a uma IA é gravada no histórico com resposta e tokens', async () => {
  const editor = await login(EDITOR);
  const res = await app.inject({
    method: 'POST', url: '/api/ai/requests', headers: { cookie: editor },
    payload: { provider: 'ok', prompt: 'Escreva um título sobre leptospirose', system: 'Você é veterinário.' },
  });
  assert.equal(res.statusCode, 201, res.body);
  const body = res.json();
  assert.equal(body.request.status, 'completed');
  assert.equal(body.responses[0].output, 'eco: Escreva um título sobre leptospirose');
  assert.equal(body.responses[0].input_tokens, 5);
  const stub = providers.get('ok') as StubProvider;
  assert.equal(stub.calls.at(-1)!.system, 'Você é veterinário.');
});

test('erro da IA é gravado como falha, com mensagem clara', async () => {
  const admin = await login(ADMIN);
  const res = await app.inject({ method: 'POST', url: '/api/ai/requests', headers: { cookie: admin }, payload: { provider: 'fail', prompt: 'teste' } });
  assert.equal(res.statusCode, 201);
  const body = res.json();
  assert.equal(body.request.status, 'failed');
  assert.match(body.responses[0].error, /chave de API inválida/);
});

test('histórico: sem permissão, cada um vê só o seu', async () => {
  const editor = await login(EDITOR);
  const admin = await login(ADMIN);
  const mine = (await app.inject({ url: '/api/ai/requests', headers: { cookie: editor } })).json();
  const all = (await app.inject({ url: '/api/ai/requests', headers: { cookie: admin } })).json();
  assert.equal(mine.total, 1);
  assert.equal(all.total, 2);
  const adminReq = all.items.find((i: { user_name: string }) => i.user_name === 'Admin');
  const peek = await app.inject({ url: `/api/ai/requests/${adminReq.id}`, headers: { cookie: editor } });
  assert.equal(peek.statusCode, 403);
});

test('teste de conexão registra resultado e aparece como último teste', async () => {
  const admin = await login(ADMIN);
  const ok = await app.inject({ method: 'POST', url: '/api/ai/providers/ok/test', headers: { cookie: admin } });
  assert.equal(ok.json().ok, true);
  const fail = await app.inject({ method: 'POST', url: '/api/ai/providers/fail/test', headers: { cookie: admin } });
  assert.equal(fail.json().ok, false);
  const list = (await app.inject({ url: '/api/ai/providers', headers: { cookie: admin } })).json().providers;
  assert.equal(list.find((p: { id: string }) => p.id === 'ok').lastTest.ok, true);
  assert.equal(list.find((p: { id: string }) => p.id === 'fail').lastTest.ok, false);
  const editor = await login(EDITOR);
  const denied = await app.inject({ method: 'POST', url: '/api/ai/providers/ok/test', headers: { cookie: editor } });
  assert.equal(denied.statusCode, 403);
});

test('painel mostra números reais do banco', async () => {
  const admin = await login(ADMIN);
  const s = (await app.inject({ url: '/api/dashboard/summary', headers: { cookie: admin } })).json();
  assert.equal(s.totals.requests, 2);
  assert.equal(s.totals.failedLast30Days, 1);
  assert.equal(s.daily.days.length, 14);
  const okSeries = s.daily.series.find((x: { provider: string }) => x.provider === 'ok');
  assert.equal(okSeries.values.at(-1), 1);
});

test('desativar usuário corta a sessão na hora', async () => {
  const admin = await login(ADMIN);
  const editor = await login(EDITOR);
  const users = (await app.inject({ url: '/api/users', headers: { cookie: admin } })).json().users;
  const ed = users.find((u: { email: string }) => u.email === EDITOR.email);
  const res = await app.inject({ method: 'PATCH', url: `/api/users/${ed.id}`, headers: { cookie: admin }, payload: { isActive: false } });
  assert.equal(res.statusCode, 200);
  const me = await app.inject({ url: '/api/auth/me', headers: { cookie: editor } });
  assert.equal(me.statusCode, 401);
  const log = await db.query(`SELECT details FROM audit_logs WHERE action = 'user.updated' AND entity_id = $1`, [ed.id]);
  assert.equal(log.rows[0].details.before.isActive, true);
  assert.equal(log.rows[0].details.after.isActive, false);
});

test('registro real das três IAs: sem chave, todas ficam como não configuradas', () => {
  const real = createProviderRegistry(config);
  assert.deepEqual([...real.keys()], ['openai', 'gemini', 'anthropic']);
  for (const p of real.values()) assert.equal(p.isConfigured(), false);
});
