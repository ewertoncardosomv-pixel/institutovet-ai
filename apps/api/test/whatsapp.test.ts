/** Etapa 14: WhatsApp (Cloud API simulada). Números e nomes são só dados de teste. */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { loadConfig } from '../src/config.js';
import { createDb, type Db } from '../src/lib/db.js';
import { runMigrations } from '../src/lib/migrator.js';
import { buildServer } from '../src/server.js';
import { Orchestrator } from '../src/ai/orchestrator.js';
import { hashPassword } from '../src/lib/passwords.js';
import type { AIProvider, GenerateInput } from '../src/ai/types.js';
import { isOptOut, parseWebhook, validSignature } from '../src/whatsapp/cloud.js';
import { brazilPhoneVariants } from '../src/leads/rules.js';

const DATABASE_URL = process.env.TEST_DATABASE_URL;
if (!DATABASE_URL) throw new Error('Defina TEST_DATABASE_URL para rodar os testes.');
const SECRET = 'segredo-do-app-de-teste';
const PHONE_ID = '1112223334';

class Stub implements AIProvider {
  readonly id = 'anthropic'; readonly label = 'Claude'; readonly vendor = 'T'; readonly defaultModel = 'm';
  calls: GenerateInput[] = [];
  isConfigured() { return true; }
  async generate(input: GenerateInput) { this.calls.push(input); return { text: 'Olá, Bia! A pós tem [INFORMAÇÃO NECESSÁRIA: carga horária].', model: 'm', inputTokens: 1, outputTokens: 1 }; }
  async listModels() { return []; }
}
const ai = new Stub();
const sent: { to: string; body: string }[] = [];
let failNext = false;
const fakeFetch = (async (input: string | URL | Request, init?: RequestInit) => {
  const u = new URL(String(input));
  if (u.pathname === `/v25.0/${PHONE_ID}/messages`) {
    if (failNext) { failNext = false; return Response.json({ error: { code: 131047, message: 'Re-engagement message' } }, { status: 400 }); }
    const b = JSON.parse(String(init!.body));
    sent.push({ to: b.to, body: b.text.body });
    return Response.json({ messaging_product: 'whatsapp', messages: [{ id: `wamid.OUT${sent.length}` }] });
  }
  if (u.pathname === `/v25.0/${PHONE_ID}`) return Response.json({ display_phone_number: '+55 48 0000-0000', verified_name: 'InstitutoVet Teste', quality_rating: 'GREEN' });
  return new Response('?', { status: 404 });
}) as typeof fetch;

let db: Db;
let app: FastifyInstance;
const cookies: Record<string, string> = {};
const call = (who: string, method: string, url: string, payload?: unknown) =>
  app.inject({ method: method as 'GET', url: `/api/whatsapp${url}`, headers: { cookie: cookies[who]! }, payload: payload as object });

const hook = (messages: unknown[] = [], statuses: unknown[] = [], contacts: unknown[] = [], phoneId = PHONE_ID) => ({
  object: 'whatsapp_business_account',
  entry: [{ id: 'WABA', changes: [{ field: 'messages', value: { messaging_product: 'whatsapp', metadata: { phone_number_id: phoneId }, contacts, messages, statuses } }] }],
});
const nowTs = (offsetSec = 0) => String(Math.floor(Date.now() / 1000) + offsetSec);
const textMsg = (from: string, id: string, body: string, offsetSec = 0) => ({ from, id, timestamp: nowTs(offsetSec), type: 'text', text: { body } });
async function post(body: unknown, secret = SECRET) {
  const raw = JSON.stringify(body);
  const sig = `sha256=${createHmac('sha256', secret).update(raw).digest('hex')}`;
  return app.inject({ method: 'POST', url: '/api/whatsapp/webhook', headers: { 'content-type': 'application/json', 'x-hub-signature-256': sig }, payload: raw });
}

before(async () => {
  db = createDb(DATABASE_URL);
  await db.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public;');
  await runMigrations(db, () => {});
  const config = loadConfig({
    NODE_ENV: 'test', DATABASE_URL, JWT_SECRET: 's'.repeat(40),
    WHATSAPP_TOKEN: 'tok', WHATSAPP_PHONE_NUMBER_ID: PHONE_ID, WHATSAPP_APP_SECRET: SECRET, WHATSAPP_VERIFY_TOKEN: 'verifica',
  } as NodeJS.ProcessEnv);
  const providers = new Map<string, AIProvider>([[ai.id, ai]]);
  app = await buildServer({ config, db, providers, orchestrator: new Orchestrator(db, providers), fetchFn: fakeFetch });
  const hash = await hashPassword('senha-teste-123');
  for (const [name, superadmin, perms] of [['admin', true, []], ['leitor', false, ['whatsapp.view']], ['outro', false, []]] as [string, boolean, string[]][]) {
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

test('assinatura, opt-out, variações do número e leitura do webhook', () => {
  const raw = Buffer.from('{"a":1}');
  const good = `sha256=${createHmac('sha256', 'k').update(raw).digest('hex')}`;
  assert.ok(validSignature(raw, good, 'k'));
  assert.ok(!validSignature(raw, good, 'outro'));
  assert.ok(!validSignature(Buffer.from('{"a":2}'), good, 'k'));
  assert.ok(!validSignature(raw, undefined, 'k'));
  assert.ok(!validSignature(raw, good, ''));
  assert.ok(isOptOut(' PARAR ')); assert.ok(isOptOut('sair.')); assert.ok(!isOptOut('quero parar de fumar'));
  assert.deepEqual(brazilPhoneVariants('554891056226').sort(), ['+554891056226', '+5548991056226'].sort());
  assert.deepEqual(brazilPhoneVariants('+5548991056226').sort(), ['+554891056226', '+5548991056226'].sort());
  assert.deepEqual(brazilPhoneVariants('554832494326').length, 1, 'fixo não ganha nono dígito');
  const p = parseWebhook(hook([{ from: '5548', id: 'x', timestamp: '1', type: 'image', image: { caption: 'raio-x' } }]), PHONE_ID);
  assert.equal(p.messages[0]!.text, '[imagem] raio-x');
  assert.equal(parseWebhook(hook([textMsg('1', 'y', 'oi')], [], [], 'OUTRO'), PHONE_ID).messages.length, 0);
});

test('verificação do webhook pela Meta', async () => {
  const ok = await app.inject({ method: 'GET', url: '/api/whatsapp/webhook?hub.mode=subscribe&hub.verify_token=verifica&hub.challenge=12345' });
  assert.equal(ok.statusCode, 200); assert.equal(ok.body, '12345');
  assert.equal((await app.inject({ method: 'GET', url: '/api/whatsapp/webhook?hub.mode=subscribe&hub.verify_token=errado&hub.challenge=1' })).statusCode, 403);
});

test('mensagem recebida: assinatura obrigatória, cria conversa e interessado, ignora repetição', async () => {
  assert.equal((await post(hook([textMsg('5548999990001', 'wamid.A', 'oi')]), 'segredo-errado')).statusCode, 401);
  assert.equal((await db.query('SELECT count(*)::int AS n FROM wa_messages')).rows[0].n, 0);
  const body = hook([textMsg('5548999990001', 'wamid.A', 'Olá, quero saber da pós de neurologia', -60)], [], [{ wa_id: '5548999990001', profile: { name: 'Bia Teste' } }]);
  assert.equal((await post(body)).statusCode, 200);
  assert.equal((await post(body)).statusCode, 200, 'a Meta reenviou');
  assert.equal((await db.query('SELECT count(*)::int AS n FROM wa_messages')).rows[0].n, 1);
  const lead = (await db.query(`SELECT * FROM leads`)).rows[0];
  assert.equal(lead.name, 'Bia Teste'); assert.equal(lead.source, 'whatsapp'); assert.equal(lead.phone, '+5548999990001');
  assert.equal(lead.consent_marketing, false, 'escrever não é autorizar divulgação');
  const ev = await db.query(`SELECT kind FROM lead_events WHERE lead_id = $1 ORDER BY created_at`, [lead.id]);
  assert.deepEqual(ev.rows.map((e) => e.kind), ['created', 'whatsapp_in']);
});

test('número sem o nono dígito encontra o interessado já cadastrado', async () => {
  const { rows } = await db.query(`INSERT INTO leads (name, phone) VALUES ('Caio Já Cadastrado', '+5548988887777') RETURNING id`);
  await post(hook([textMsg('554888887777', 'wamid.C1', 'Bom dia')]));
  const conv = (await db.query(`SELECT lead_id FROM wa_conversations WHERE wa_id = '554888887777'`)).rows[0];
  assert.equal(conv.lead_id, rows[0].id);
  assert.equal((await db.query(`SELECT count(*)::int AS n FROM leads`)).rows[0].n, 2);
});

test('permissões e lista de conversas', async () => {
  assert.equal((await call('outro', 'GET', '/conversations')).statusCode, 403);
  const r = await call('leitor', 'GET', '/conversations');
  assert.equal(r.statusCode, 200);
  assert.equal(r.json().conversations.length, 2);
  const bia = r.json().conversations.find((c: { contact_name: string }) => c.contact_name === 'Bia Teste');
  assert.equal(bia.unread, 1); assert.equal(bia.window_open, true);
  const d = (await call('leitor', 'GET', `/conversations/${bia.id}`)).json();
  assert.equal(d.messages.length, 1);
  assert.equal((await call('leitor', 'GET', '/conversations')).json().conversations.find((c: { id: string }) => c.id === bia.id).unread, 0, 'abrir marca como lida');
  assert.equal((await call('leitor', 'POST', `/conversations/${bia.id}/send`, { text: 'oi' })).statusCode, 403);
});

test('sugestão da IA: primeiro nome e conversa, sem número; não é enviada sozinha', async () => {
  const bia = (await db.query(`SELECT id FROM wa_conversations WHERE contact_name = 'Bia Teste'`)).rows[0];
  const r = await call('admin', 'POST', `/conversations/${bia.id}/suggest`, { provider: 'anthropic' });
  assert.equal(r.statusCode, 200, r.body);
  assert.equal(r.json().pending, 1);
  const prompt = ai.calls.at(-1)!.prompt;
  assert.match(prompt, /Primeiro nome da pessoa: Bia/);
  assert.match(prompt, /Pessoa: Olá, quero saber da pós de neurologia/);
  assert.ok(!/99999|5548/.test(prompt));
  assert.equal(sent.length, 0);
});

test('envio: bloqueia marcação pendente; envia dentro de 24 h; atualiza status só para frente', async () => {
  const bia = (await db.query(`SELECT id, lead_id FROM wa_conversations WHERE contact_name = 'Bia Teste'`)).rows[0];
  assert.equal((await call('admin', 'POST', `/conversations/${bia.id}/send`, { text: 'A pós tem [INFORMAÇÃO NECESSÁRIA: carga].' })).statusCode, 400);
  const r = await call('admin', 'POST', `/conversations/${bia.id}/send`, { text: 'Olá, Bia! Vou te enviar o programa.' });
  assert.equal(r.statusCode, 200, r.body);
  assert.deepEqual(sent.at(-1), { to: '5548999990001', body: 'Olá, Bia! Vou te enviar o programa.' });
  const lead = (await db.query('SELECT stage, last_contact_at FROM leads WHERE id = $1', [bia.lead_id])).rows[0];
  assert.equal(lead.stage, 'contato');
  await post(hook([], [{ id: 'wamid.OUT1', status: 'read', timestamp: nowTs(), recipient_id: '5548999990001' }]));
  await post(hook([], [{ id: 'wamid.OUT1', status: 'delivered', timestamp: nowTs(), recipient_id: '5548999990001' }]));
  assert.equal((await db.query(`SELECT status FROM wa_messages WHERE wa_message_id = 'wamid.OUT1'`)).rows[0].status, 'read');
  failNext = true;
  const fail = await call('admin', 'POST', `/conversations/${bia.id}/send`, { text: 'Outra mensagem' });
  assert.equal(fail.statusCode, 502);
  assert.match(fail.json().error, /131047/);
  assert.equal((await db.query(`SELECT status FROM wa_messages WHERE body = 'Outra mensagem'`)).rows[0].status, 'failed');
  const audits = JSON.stringify((await db.query(`SELECT details FROM audit_logs WHERE action = 'whatsapp.message_sent'`)).rows);
  assert.ok(!/Bia|programa/.test(audits), 'auditoria sem conteúdo');
});

test('janela de 24 h e pedido para parar', async () => {
  await post(hook([textMsg('5548911112222', 'wamid.OLD', 'oi', -25 * 3600)]));
  const old = (await db.query(`SELECT id FROM wa_conversations WHERE wa_id = '5548911112222'`)).rows[0];
  const r = await call('admin', 'POST', `/conversations/${old.id}/send`, { text: 'Olá!' });
  assert.equal(r.statusCode, 409); assert.match(r.json().error, /24 horas/);

  await post(hook([textMsg('5548999990001', 'wamid.STOP', 'Parar')]));
  const bia = (await db.query(`SELECT id, lead_id FROM wa_conversations WHERE contact_name = 'Bia Teste'`)).rows[0];
  assert.equal((await call('admin', 'POST', `/conversations/${bia.id}/send`, { text: 'Tudo bem!' })).statusCode, 409);
  const lead = (await db.query('SELECT do_not_contact FROM leads WHERE id = $1', [bia.lead_id])).rows[0];
  assert.equal(lead.do_not_contact, true);
  await post(hook([textMsg('5548999990001', 'wamid.BACK', 'Mudei de ideia, quero saber das datas', 5)]));
  assert.equal((await call('admin', 'POST', `/conversations/${bia.id}/send`, { text: 'Claro!' })).statusCode, 200, 'ela escreveu de novo');
});

test('anonimizar o interessado apaga a conversa do WhatsApp', async () => {
  const bia = (await db.query(`SELECT id, lead_id FROM wa_conversations WHERE contact_name = 'Bia Teste'`)).rows[0];
  const r = await app.inject({ method: 'POST', url: `/api/leads/${bia.lead_id}/anonymize`, headers: { cookie: cookies.admin! }, payload: { reason: 'pedido do titular' } });
  assert.equal(r.statusCode, 200, r.body);
  const conv = (await db.query('SELECT wa_id, contact_name FROM wa_conversations WHERE id = $1', [bia.id])).rows[0];
  assert.match(conv.wa_id, /^anonimizado-/); assert.equal(conv.contact_name, '');
  assert.ok((await db.query('SELECT body FROM wa_messages WHERE conversation_id = $1', [bia.id])).rows.every((m) => m.body === ''));
  assert.ok(!(await call('admin', 'GET', '/conversations')).json().conversations.some((c: { id: string }) => c.id === bia.id));
});

test('teste de conexão com a Meta', async () => {
  const r = await call('admin', 'POST', '/test');
  assert.equal(r.statusCode, 200, r.body);
  assert.equal(r.json().name, 'InstitutoVet Teste');
});
