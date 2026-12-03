/** Etapa 13: funil de matrículas. Os nomes e contatos abaixo são só dados de teste. */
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
import { normalizePhone, firstName } from '../src/leads/rules.js';

const DATABASE_URL = process.env.TEST_DATABASE_URL;
if (!DATABASE_URL) throw new Error('Defina TEST_DATABASE_URL para rodar os testes.');

class Stub implements AIProvider {
  readonly id = 'anthropic'; readonly label = 'Claude'; readonly vendor = 'T'; readonly defaultModel = 'm';
  calls: GenerateInput[] = [];
  reply = 'Olá, Ana! Obrigado pelo interesse na pós. Posso te ajudar com alguma dúvida?';
  isConfigured() { return true; }
  async generate(input: GenerateInput) { this.calls.push(input); return { text: this.reply, model: 'm', inputTokens: 1, outputTokens: 1 }; }
  async listModels() { return []; }
}
const ai = new Stub();
let db: Db;
let app: FastifyInstance;
const cookies: Record<string, string> = {};
const ids: Record<string, string> = {};
const call = (who: string, method: string, url: string, payload?: unknown) =>
  app.inject({ method: method as 'GET', url: `/api/leads${url}`, headers: { cookie: cookies[who]! }, payload: payload as object });

before(async () => {
  db = createDb(DATABASE_URL);
  await db.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public;');
  await runMigrations(db, () => {});
  const config = loadConfig({ NODE_ENV: 'test', DATABASE_URL, JWT_SECRET: 's'.repeat(40) } as NodeJS.ProcessEnv);
  const providers = new Map<string, AIProvider>([[ai.id, ai]]);
  app = await buildServer({ config, db, providers, orchestrator: new Orchestrator(db, providers) });
  const hash = await hashPassword('senha-teste-123');
  for (const [name, superadmin, perms] of [
    ['admin', true, []], ['comercial', false, ['leads.view', 'leads.edit']], ['leitor', false, ['leads.view']], ['outro', false, []],
  ] as [string, boolean, string[]][]) {
    const { rows } = await db.query<{ id: string }>(`INSERT INTO users (name, email, password_hash, is_superadmin) VALUES ($1, $2, $3, $4) RETURNING id`, [name, `${name}@t.local`, hash, superadmin]);
    ids[name] = rows[0]!.id;
    for (const p of perms) await db.query('INSERT INTO user_permissions VALUES ($1, $2)', [rows[0]!.id, p]);
    const login = await app.inject({ method: 'POST', url: '/api/auth/login', payload: { email: `${name}@t.local`, password: 'senha-teste-123' } });
    cookies[name] = `ivai_session=${login.cookies.find((c) => c.name === 'ivai_session')!.value}`;
  }
  const item = await db.query(`INSERT INTO catalog_items (kind, title, summary) VALUES ('course', 'Pós de Teste em Neurologia', 'Resumo de teste') RETURNING id`);
  ids.item = item.rows[0].id;
});

after(async () => {
  await app?.close();
  await db?.end();
});

test('normalização de telefone e primeiro nome', () => {
  assert.equal(normalizePhone('(48) 99105-6226'), '+5548991056226');
  assert.equal(normalizePhone('48 3249-4326'), '+554832494326');
  assert.equal(normalizePhone('+55 48 99105-6226'), '+5548991056226');
  assert.equal(normalizePhone('5548991056226'), '+5548991056226');
  assert.equal(normalizePhone('+1 415 555 0100'), '+14155550100');
  assert.equal(normalizePhone('123'), null);
  assert.equal(normalizePhone(''), null);
  assert.equal(firstName('  Ana Paula Souza '), 'Ana');
});

test('cadastro: permissões, contato obrigatório, consentimento com origem, duplicidade', async () => {
  assert.equal((await call('outro', 'GET', '/')).statusCode, 403);
  assert.equal((await call('leitor', 'POST', '/', { name: 'Ana Teste', phone: '48991110000' })).statusCode, 403);
  assert.equal((await call('comercial', 'POST', '/', { name: 'Ana Teste' })).statusCode, 400);
  assert.equal((await call('comercial', 'POST', '/', { name: 'Ana Teste', phone: '123' })).statusCode, 400);
  assert.equal((await call('comercial', 'POST', '/', { name: 'Ana Teste', phone: '48991110000', consent_marketing: true })).statusCode, 400);
  const r = await call('comercial', 'POST', '/', {
    name: 'Ana Teste Souza', phone: '(48) 99111-0000', email: 'Ana@Teste.local', catalog_item_id: ids.item, source: 'whatsapp',
    consent_marketing: true, consent_source: 'pediu informações pelo WhatsApp',
  });
  assert.equal(r.statusCode, 201, r.body);
  const lead = r.json().lead;
  ids.ana = lead.id;
  assert.equal(lead.phone, '+5548991110000');
  assert.equal(lead.email, 'ana@teste.local');
  assert.equal(lead.stage, 'novo');
  assert.equal(lead.owner_id, ids.comercial);
  assert.equal(lead.catalog_title, 'Pós de Teste em Neurologia');
  assert.ok(lead.consent_at);
  const dup = await call('comercial', 'POST', '/', { name: 'Outra Pessoa', phone: '48 99111 0000' });
  assert.equal(dup.statusCode, 409);
  assert.equal(dup.json().existingId, ids.ana);
  const dupMail = await call('comercial', 'POST', '/', { name: 'Outra Pessoa', email: 'ANA@teste.local' });
  assert.equal(dupMail.statusCode, 409);
  const b = await call('comercial', 'POST', '/', { name: 'Bruno Teste', email: 'bruno@teste.local', interest: 'imersão hospitalar', source: 'instagram' });
  ids.bruno = b.json().lead.id;
});

test('estágios: contato registrado move de novo para contato; perda exige motivo', async () => {
  const c = await call('comercial', 'POST', `/${ids.ana}/events`, { kind: 'contact', text: 'Enviei o programa da pós pelo WhatsApp.' });
  assert.equal(c.statusCode, 200, c.body);
  assert.equal(c.json().lead.stage, 'contato');
  assert.ok(c.json().lead.last_contact_at);
  assert.equal((await call('comercial', 'POST', `/${ids.bruno}/stage`, { stage: 'perdido' })).statusCode, 400);
  const lost = await call('comercial', 'POST', `/${ids.bruno}/stage`, { stage: 'perdido', lostReason: 'data não serve' });
  assert.equal(lost.json().lead.stage, 'perdido');
  assert.equal(lost.json().lead.lost_reason, 'data não serve');
  const d = (await call('leitor', 'GET', `/${ids.ana}`)).json();
  assert.deepEqual(d.events.map((e: { kind: string }) => e.kind).sort(), ['consent', 'contact', 'created', 'stage']);
});

test('edição com controle de versão e sem perder campos não enviados', async () => {
  const cur = (await call('comercial', 'GET', `/${ids.ana}`)).json().lead;
  const r = await call('comercial', 'PATCH', `/${ids.ana}`, { version: cur.version, next_action: 'Ligar para tirar dúvidas', next_action_at: '2026-11-20' });
  assert.equal(r.statusCode, 200, r.body);
  assert.equal(r.json().lead.next_action_at, '2026-11-20');
  assert.equal(r.json().lead.email, 'ana@teste.local');
  assert.equal((await call('comercial', 'PATCH', `/${ids.ana}`, { version: cur.version, notes: 'x' })).statusCode, 409);
  assert.equal((await call('comercial', 'PATCH', `/${ids.ana}`, { version: cur.version + 1, next_action_at: '2026-02-30' })).statusCode, 400);
  assert.equal((await call('comercial', 'PATCH', `/${ids.ana}`, { version: cur.version + 1, email: 'bruno@teste.local' })).statusCode, 409);
});

test('busca e filtros', async () => {
  assert.equal((await call('leitor', 'GET', '/?search=ana')).json().leads.length, 1);
  assert.equal((await call('leitor', 'GET', '/?search=99111')).json().leads.length, 1);
  assert.equal((await call('leitor', 'GET', '/?stage=perdido')).json().leads.length, 1);
  assert.equal((await call('leitor', 'GET', `/?item=${ids.item}`)).json().leads.length, 1);
});

test('sugestão de mensagem: só o primeiro nome vai para a IA, sem telefone nem e-mail', async () => {
  const r = await call('admin', 'POST', `/${ids.ana}/suggest`, { provider: 'anthropic', goal: 'responder sobre a carga horária' });
  assert.equal(r.statusCode, 200, r.body);
  assert.match(r.json().text, /Ana/);
  const sent = ai.calls.at(-1)!;
  assert.match(sent.prompt, /Primeiro nome do interessado: Ana\b/);
  assert.match(sent.prompt, /Pós de Teste em Neurologia/);
  assert.match(sent.prompt, /Enviei o programa/);
  assert.ok(!/Souza|99111|teste\.local/.test(sent.prompt), 'não envia sobrenome, telefone nem e-mail');
  ai.reply = 'A carga horária é [INFORMAÇÃO NECESSÁRIA: carga horária da pós].';
  assert.equal((await call('admin', 'POST', `/${ids.ana}/suggest`, { provider: 'anthropic' })).json().pending, 1);
});

test('ligar à venda da Hotmart marca como matriculado', async () => {
  await db.query(`INSERT INTO hotmart_sales (transaction, product_id, product_name, status, price_value, currency) VALUES ('HP123', 1, 'Pós Teste', 'APPROVED', 100, 'BRL')`);
  assert.equal((await call('comercial', 'POST', `/${ids.ana}/sale`, { transaction: 'NAOEXISTE' })).statusCode, 404);
  const r = await call('comercial', 'POST', `/${ids.ana}/sale`, { transaction: 'HP123' });
  assert.equal(r.statusCode, 200, r.body);
  assert.equal(r.json().lead.stage, 'matriculado');
  assert.ok(r.json().lead.won_at);
  assert.equal((await call('comercial', 'POST', `/${ids.bruno}/sale`, { transaction: 'HP123' })).statusCode, 409);
});

test('indicadores do funil', async () => {
  const m = (await call('leitor', 'GET', '/metrics?from=2000-01-01&to=2100-12-31')).json();
  assert.equal(m.total, 2);
  assert.equal(m.byStage.matriculado, 1);
  assert.equal(m.byStage.perdido, 1);
  assert.equal(m.conversionRate, 50);
  const src = m.bySource.find((s: { source: string }) => s.source === 'whatsapp');
  assert.equal(src.won, 1);
});

test('LGPD: exportar e anonimizar; auditoria sem dados pessoais', async () => {
  assert.equal((await call('comercial', 'GET', `/${ids.ana}/export`)).statusCode, 403);
  const ex = await call('admin', 'GET', `/${ids.ana}/export`);
  assert.equal(ex.statusCode, 200);
  assert.equal(ex.json().dados.phone, '+5548991110000');
  assert.ok(ex.json().historico.length >= 4);
  assert.equal((await call('admin', 'POST', `/${ids.ana}/anonymize`, { reason: 'x' })).statusCode, 400);
  const an = await call('admin', 'POST', `/${ids.ana}/anonymize`, { reason: 'pedido do titular' });
  assert.equal(an.statusCode, 200, an.body);
  const l = an.json().lead;
  assert.equal(l.phone, null); assert.equal(l.email, null); assert.equal(l.name, 'Titular anonimizado'); assert.equal(l.do_not_contact, true);
  assert.equal(l.stage, 'matriculado', 'mantém o dado estatístico');
  const ev = await db.query(`SELECT text FROM lead_events WHERE lead_id = $1 AND kind <> 'anonymized'`, [ids.ana]);
  assert.ok(ev.rows.every((e) => e.text === ''));
  assert.equal((await call('comercial', 'PATCH', `/${ids.ana}`, { version: l.version, notes: 'x' })).statusCode, 409);
  // O mesmo telefone pode ser cadastrado de novo (novo consentimento).
  assert.equal((await call('comercial', 'POST', '/', { name: 'Ana Teste', phone: '48991110000' })).statusCode, 201);
  const audits = JSON.stringify((await db.query(`SELECT details FROM audit_logs WHERE action LIKE 'lead.%'`)).rows);
  assert.ok(!/Ana|99111|teste\.local/.test(audits), 'auditoria sem dados pessoais');
});

test('indicadores por interesse não misturam interesses diferentes sem curso cadastrado', async () => {
  await call('comercial', 'POST', '/', { name: 'Caio Teste', email: 'caio@teste.local', interest: 'Imersão Hospitalar' });
  await call('comercial', 'POST', '/', { name: 'Duda Teste', email: 'duda@teste.local', interest: 'pós em cardiologia' });
  const m = (await call('leitor', 'GET', '/metrics?from=2000-01-01&to=2100-12-31')).json();
  const imersao = m.byItem.find((r: { title: string }) => /imersão hospitalar/i.test(r.title));
  assert.equal(imersao.total, 2, 'Bruno e Caio, mesmo com maiúsculas diferentes');
  assert.ok(m.byItem.some((r: { title: string }) => r.title === 'pós em cardiologia'));
});
