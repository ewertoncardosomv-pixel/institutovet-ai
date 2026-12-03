/**
 * Testes da central de conteúdo (fluxo de aprovação, permissões, versões, SEO pela IA).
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
import { slugify } from '../src/routes/content.js';
import type { AIProvider, GenerateInput } from '../src/ai/types.js';

const DATABASE_URL = process.env.TEST_DATABASE_URL;
if (!DATABASE_URL) throw new Error('Defina TEST_DATABASE_URL para rodar os testes.');

class SeoStub implements AIProvider {
  readonly id = 'seo'; readonly label = 'IA SEO'; readonly vendor = 'Teste'; readonly defaultModel = 'm';
  reply = '';
  last: GenerateInput | null = null;
  isConfigured() { return true; }
  async generate(input: GenerateInput) { this.last = input; return { text: this.reply, model: 'm', inputTokens: 1, outputTokens: 1 }; }
  async listModels() { return []; }
}

let db: Db;
let app: FastifyInstance;
const seo = new SeoStub();
const cookies: Record<string, string> = {};

const api = (who: string, method: string, url: string, payload?: unknown) =>
  app.inject({ method: method as 'GET', url: `/api/content${url}`, headers: { cookie: cookies[who]! }, payload: payload as object });

before(async () => {
  db = createDb(DATABASE_URL);
  await db.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public;');
  await runMigrations(db, () => {});
  const config = loadConfig({ NODE_ENV: 'test', DATABASE_URL, JWT_SECRET: 'c'.repeat(40) } as NodeJS.ProcessEnv);
  const providers = new Map<string, AIProvider>([[seo.id, seo]]);
  app = await buildServer({ config, db, providers, orchestrator: new Orchestrator(db, providers) });
  const hash = await hashPassword('senha-teste-123');
  const users: [string, boolean, string[]][] = [
    ['admin', true, []],
    ['editor', false, ['content.edit', 'ai.use']],
    ['revisor', false, ['content.approve']],
    ['editor2', false, ['content.edit', 'content.approve']],
    ['leitor', false, []],
  ];
  for (const [name, superadmin, perms] of users) {
    const { rows } = await db.query<{ id: string }>(
      `INSERT INTO users (name, email, password_hash, is_superadmin) VALUES ($1, $2, $3, $4) RETURNING id`,
      [name, `${name}@t.local`, hash, superadmin],
    );
    for (const p of perms) await db.query('INSERT INTO user_permissions VALUES ($1, $2)', [rows[0]!.id, p]);
    const login = await app.inject({ method: 'POST', url: '/api/auth/login', payload: { email: `${name}@t.local`, password: 'senha-teste-123' } });
    cookies[name] = `ivai_session=${login.cookies.find((c) => c.name === 'ivai_session')!.value}`;
  }
});

after(async () => {
  await app.close();
  await db.end();
});

async function newItem(title = 'Doença do disco intervertebral em cães', body = '# DDIV\n\nTexto do artigo.') {
  const r = await api('editor', 'POST', '/', { type: 'article', title, body });
  assert.equal(r.statusCode, 201, r.body);
  return r.json().item as { id: string; version: number; status: string; slug: string };
}

test('slug sem acentos e com hífens', () => {
  assert.equal(slugify('Doença do Disco Intervertebral: guia!'), 'doenca-do-disco-intervertebral-guia');
});

test('permissões: sem permissão não vê nem cria', async () => {
  assert.equal((await api('leitor', 'GET', '/')).statusCode, 403);
  assert.equal((await api('leitor', 'POST', '/', { title: 'x', body: 'y' })).statusCode, 403);
  assert.equal((await api('revisor', 'GET', '/')).statusCode, 200, 'revisor vê a lista');
  assert.equal((await api('revisor', 'POST', '/', { title: 'abc', body: 'y' })).statusCode, 403, 'revisor não cria');
});

test('fluxo completo: rascunho → revisão → aprovado → publicado, tudo registrado', async () => {
  const item = await newItem();
  assert.equal(item.status, 'draft');
  assert.equal(item.slug, 'doenca-do-disco-intervertebral-em-caes');

  assert.equal((await api('editor', 'POST', `/${item.id}/submit`)).json().item.status, 'in_review');
  const noCheck = await api('revisor', 'POST', `/${item.id}/approve`, {});
  assert.equal(noCheck.statusCode, 400, 'aprovar sem confirmar a conferência é barrado');
  const ok = await api('revisor', 'POST', `/${item.id}/approve`, { factsChecked: true, note: 'Revisado.' });
  assert.equal(ok.json().item.status, 'approved');
  assert.equal(ok.json().item.approved_version, 1);

  assert.equal((await api('revisor', 'POST', `/${item.id}/publish`, {})).statusCode, 400, 'publicar exige URL');
  const pub = await api('revisor', 'POST', `/${item.id}/publish`, { url: 'https://institutovet-site.pages.dev/blog/ddiv/' });
  assert.equal(pub.json().item.status, 'published');

  const detail = (await api('editor', 'GET', `/${item.id}`)).json();
  assert.deepEqual(detail.reviews.map((r: { action: string }) => r.action), ['publish', 'approve', 'submit']);
  const audit = await db.query(`SELECT action FROM audit_logs WHERE entity_id = $1 ORDER BY id`, [item.id]);
  assert.deepEqual(audit.rows.map((r) => r.action), ['content.created', 'content.submit', 'content.approve', 'content.publish']);
});

test('quem não tem permissão de aprovar não aprova; ninguém (exceto superadmin) aprova o próprio envio', async () => {
  const item = await newItem('Conteúdo do editor2');
  await app.inject({ method: 'POST', url: `/api/content/${item.id}/submit`, headers: { cookie: cookies.editor2! } });
  assert.equal((await api('editor', 'POST', `/${item.id}/approve`, { factsChecked: true })).statusCode, 403);
  const self = await app.inject({ method: 'POST', url: `/api/content/${item.id}/approve`, headers: { cookie: cookies.editor2! }, payload: { factsChecked: true } });
  assert.equal(self.statusCode, 400);
  assert.match(self.json().error, /Outra pessoa precisa aprovar/);
  assert.equal((await api('admin', 'POST', `/${item.id}/approve`, { factsChecked: true })).statusCode, 200);
});

test('pedir ajustes e recusar exigem observação; recusado só volta reabrindo', async () => {
  const item = await newItem('Para ajustes');
  await api('editor', 'POST', `/${item.id}/submit`);
  assert.equal((await api('revisor', 'POST', `/${item.id}/request_changes`, {})).statusCode, 400);
  assert.equal((await api('revisor', 'POST', `/${item.id}/request_changes`, { note: 'Citar fonte da dose.' })).json().item.status, 'draft');

  await api('editor', 'POST', `/${item.id}/submit`);
  assert.equal((await api('revisor', 'POST', `/${item.id}/reject`, { note: 'Fora do escopo.' })).json().item.status, 'rejected');
  const edit = await api('editor', 'PATCH', `/${item.id}`, { version: 1, body: 'novo' });
  assert.equal(edit.statusCode, 409, 'recusado não se edita sem reabrir');
  assert.equal((await api('editor', 'POST', `/${item.id}/reopen`)).json().item.status, 'draft');
});

test('não pula etapas: aprovar rascunho ou publicar sem aprovação é barrado', async () => {
  const item = await newItem('Sem atalhos');
  assert.equal((await api('revisor', 'POST', `/${item.id}/approve`, { factsChecked: true })).statusCode, 409);
  assert.equal((await api('revisor', 'POST', `/${item.id}/publish`, { url: 'https://x.dev/a' })).statusCode, 409);
});

test('em revisão não se edita', async () => {
  const item = await newItem('Travado');
  await api('editor', 'POST', `/${item.id}/submit`);
  const r = await api('editor', 'PATCH', `/${item.id}`, { version: 1, title: 'Mudou' });
  assert.equal(r.statusCode, 409);
  assert.match(r.json().error, /em revisão/);
});

test('editar conteúdo aprovado volta para rascunho e anula a aprovação', async () => {
  const item = await newItem('Aprovado e editado');
  await api('editor', 'POST', `/${item.id}/submit`);
  await api('revisor', 'POST', `/${item.id}/approve`, { factsChecked: true });
  const r = await api('editor', 'PATCH', `/${item.id}`, { version: 1, body: 'Texto alterado depois da aprovação' });
  assert.equal(r.statusCode, 200);
  assert.equal(r.json().item.status, 'draft');
  assert.equal(r.json().item.approved_by, null);
  assert.equal(r.json().approvalInvalidated, true);
  const reviews = (await api('editor', 'GET', `/${item.id}`)).json().reviews;
  assert.equal(reviews[0].action, 'invalidate');
});

test('versões: cada edição guarda a anterior; edição simultânea é barrada', async () => {
  const item = await newItem('Versionado', 'v1');
  const r1 = await api('editor', 'PATCH', `/${item.id}`, { version: 1, body: 'v2' });
  assert.equal(r1.json().item.version, 2);
  const stale = await api('editor2', 'PATCH', `/${item.id}`, { version: 1, body: 'conflito' });
  assert.equal(stale.statusCode, 409);
  assert.match(stale.json().error, /Outra pessoa salvou/);
  const v1 = (await api('editor', 'GET', `/${item.id}/revisions/1`)).json();
  assert.equal(v1.snapshot.body, 'v1');
  const same = await api('editor', 'PATCH', `/${item.id}`, { version: 2, body: 'v2' });
  assert.equal(same.json().changed, false, 'salvar sem mudança não cria versão');
});

test('criar conteúdo a partir de uma resposta de IA', async () => {
  const { rows } = await db.query<{ id: string }>(
    `INSERT INTO ai_requests (user_id, mode, title, prompt, status, final_output)
     SELECT id, 'collaborative', 'Artigo DDIV', 'pedido', 'completed', '# Guia da DDIV\n\nTexto consolidado.' FROM users WHERE email = 'editor@t.local' RETURNING id`,
  );
  const r = await api('editor', 'POST', '/', { type: 'article', sourceRequestId: rows[0]!.id });
  assert.equal(r.statusCode, 201, r.body);
  assert.equal(r.json().item.title, 'Artigo DDIV');
  assert.match(r.json().item.body, /Texto consolidado/);
  assert.equal(r.json().item.source_request_id, rows[0]!.id);
  // Quem não é dono da solicitação nem tem history.view não pode usá-la
  const other = await app.inject({ method: 'POST', url: '/api/content', headers: { cookie: cookies.editor2! }, payload: { sourceRequestId: rows[0]!.id } });
  assert.equal(other.statusCode, 403);
});

test('sugestão de SEO pela IA: JSON validado, slug normalizado e uso registrado no histórico', async () => {
  const item = await newItem('SEO teste', 'Texto sobre hérnia de disco em cães.');
  seo.reply = 'Claro!\n```json\n{"seo_title":"Hérnia de disco em cães: guia","seo_description":"Entenda sinais, diagnóstico e tratamento da hérnia de disco em cães, com orientação veterinária clara para tutores e profissionais.","focus_keyword":"hérnia de disco em cães","slug":"Hérnia de Disco em Cães","excerpt":"Resumo."}\n```';
  const r = await api('editor', 'POST', `/${item.id}/seo-suggest`, { provider: 'seo' });
  assert.equal(r.statusCode, 200, r.body);
  assert.equal(r.json().suggestion.slug, 'hernia-de-disco-em-caes');
  assert.match(seo.last!.prompt, /hérnia de disco em cães/);
  const req = await db.query(`SELECT title, status FROM ai_requests WHERE id = $1`, [r.json().requestId]);
  assert.equal(req.rows[0].status, 'completed');
  assert.match(req.rows[0].title, /^Sugestão de SEO/);
  // A sugestão não altera o conteúdo sozinha
  assert.equal((await api('editor', 'GET', `/${item.id}`)).json().item.seo_title, '');

  seo.reply = 'Não sei responder em JSON.';
  const bad = await api('editor', 'POST', `/${item.id}/seo-suggest`, { provider: 'seo' });
  assert.equal(bad.statusCode, 502);
  assert.match(bad.json().error, /formato esperado/);
});

test('lista com filtros e contagem por situação', async () => {
  const all = (await api('revisor', 'GET', '/')).json();
  assert.ok(all.items.length >= 8);
  assert.equal(all.counts.published, 1);
  const drafts = (await api('revisor', 'GET', '/?status=draft')).json();
  assert.ok(drafts.items.every((i: { status: string }) => i.status === 'draft'));
  const search = (await api('revisor', 'GET', '/?q=Versionado')).json();
  assert.equal(search.items.length, 1);
});

test('não aprova com marcações [FONTE NECESSÁRIA] ou [CONFERIR DOSE] pendentes', async () => {
  const item = await newItem('Com marcações', 'Use 2 mg/kg [CONFERIR DOSE]. Afirmação [FONTE NECESSÁRIA].');
  await api('editor', 'POST', `/${item.id}/submit`);
  const blocked = await api('revisor', 'POST', `/${item.id}/approve`, { factsChecked: true });
  assert.equal(blocked.statusCode, 400);
  assert.match(blocked.json().error, /1 \[FONTE NECESSÁRIA\] e 1 \[CONFERIR DOSE\]/);
  await api('revisor', 'POST', `/${item.id}/request_changes`, { note: 'Conferir dose e citar fonte.' });
  await api('editor', 'PATCH', `/${item.id}`, { version: 1, body: 'Use 2 mg/kg (conforme bula). Afirmação conferida.' });
  await api('editor', 'POST', `/${item.id}/submit`);
  assert.equal((await api('revisor', 'POST', `/${item.id}/approve`, { factsChecked: true })).statusCode, 200);
});
