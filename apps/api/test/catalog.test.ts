/**
 * Testes do catálogo de cursos e eBooks (Etapa 7) contra PostgreSQL real, com IA dublê.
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
import { countPendingMarkers, describePendingMarkers } from '../src/lib/markers.js';
import { itemSheet, type CatalogItem } from '../src/catalog/copy.js';

const DATABASE_URL = process.env.TEST_DATABASE_URL;
if (!DATABASE_URL) throw new Error('Defina TEST_DATABASE_URL para rodar os testes.');

class Stub implements AIProvider {
  readonly id = 'anthropic'; readonly label = 'Claude'; readonly vendor = 'T'; readonly defaultModel = 'm';
  calls: GenerateInput[] = [];
  reply = '# Curso X\n\nTexto. Inscreva-se: [INFORMAÇÃO NECESSÁRIA: link de compra]\n---PONTOS-A-VERIFICAR---\n- Conferir o link de compra';
  fail = false;
  isConfigured() { return true; }
  async generate(input: GenerateInput) {
    this.calls.push(input);
    if (this.fail) throw Object.assign(new Error('x'), { status: 500 });
    return { text: this.reply, model: 'm', inputTokens: 1, outputTokens: 1 };
  }
  async listModels() { return []; }
}
const ai = new Stub();

let db: Db;
let app: FastifyInstance;
const cookies: Record<string, string> = {};
const call = (who: string, method: string, url: string, payload?: unknown) =>
  app.inject({ method: method as 'GET', url, headers: { cookie: cookies[who]! }, payload: payload as object });

before(async () => {
  db = createDb(DATABASE_URL);
  await db.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public;');
  await runMigrations(db, () => {});
  const config = loadConfig({ NODE_ENV: 'test', DATABASE_URL, JWT_SECRET: 'c'.repeat(40) } as NodeJS.ProcessEnv);
  const providers = new Map<string, AIProvider>([[ai.id, ai]]);
  app = await buildServer({ config, db, providers, orchestrator: new Orchestrator(db, providers) });
  const hash = await hashPassword('senha-teste-123');
  const users: [string, boolean, string[]][] = [
    ['admin', true, []],
    ['editor', false, ['catalog.edit', 'ai.use', 'content.edit']],
    ['catalogo', false, ['catalog.edit']],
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
  await app?.close();
  await db?.end();
});

test('marcações de pendência: conta as três, inclusive [INFORMAÇÃO NECESSÁRIA: ...]', () => {
  const c = countPendingMarkers('a [FONTE NECESSÁRIA] b [INFORMAÇÃO NECESSÁRIA: preço] c [INFORMAÇÃO NECESSÁRIA] d [CONFERIR DOSE] [INFORMAÇÃO]');
  assert.deepEqual(c, { fonte: 1, dose: 1, info: 2, total: 4 });
  assert.equal(describePendingMarkers(c), '1 [FONTE NECESSÁRIA], 1 [CONFERIR DOSE] e 2 [INFORMAÇÃO NECESSÁRIA]');
  assert.equal(describePendingMarkers(countPendingMarkers('[CONFERIR DOSE]')), '1 [CONFERIR DOSE]');
});

test('ficha enviada à IA: formata preço, data e horas; campos vazios viram "não informado"', () => {
  const base = {
    id: 'x', kind: 'course', status: 'draft', title: 'Neuro', subtitle: '', authors: '', summary: 'Resumo', audience: '', outcomes: '', program: '',
    differentials: '', modality: 'presencial', workload_hours: 20.5, start_date: '2027-03-09', location: 'Florianópolis', certificate: true,
    pages: null, formats: '', isbn: '', price_cents: 149700, price_note: 'em até 12x', sales_url: '',
  } as CatalogItem;
  const s = itemSheet(base);
  assert.match(s, /Investimento: R\$\s1\.497,00 \(em até 12x\)/);
  assert.match(s, /Data de início: 09\/03\/2027/);
  assert.match(s, /Carga horária: 20,5 horas/);
  assert.match(s, /Subtítulo: não informado/);
  assert.match(s, /Link de compra\/inscrição: não informado/);
  assert.match(itemSheet({ ...base, price_cents: 0, modality: 'online', workload_hours: 8 }), /Investimento: gratuito[\s\S]*/);
  assert.match(itemSheet({ ...base, workload_hours: 8 }), /Carga horária: 8 horas/);
  assert.match(itemSheet({ ...base, kind: 'ebook', pages: 320 }), /Páginas: 320/);
});

let courseId = '';

test('cadastro: exige permissão, valida campos e registra auditoria', async () => {
  const payload = {
    kind: 'course', title: 'Neurologia da coluna em cães', summary: 'Abordagem clínica e cirúrgica das doenças da coluna.',
    authors: 'Prof. Fulano', modality: 'presencial', workload_hours: 16, start_date: '2027-03-09', location: 'Florianópolis/SC',
    price_cents: 149700, internal_notes: 'margem secreta', outcomes: 'Exame neurológico\nLocalização da lesão',
  };
  assert.equal((await call('leitor', 'POST', '/api/catalog', payload)).statusCode, 403);
  const badUrl = await call('catalogo', 'POST', '/api/catalog', { ...payload, sales_url: 'meusite' });
  assert.equal(badUrl.statusCode, 400);
  assert.equal((await call('catalogo', 'POST', '/api/catalog', { ...payload, title: 'x' })).statusCode, 400);
  assert.equal((await call('catalogo', 'POST', '/api/catalog', { ...payload, price_cents: -1 })).statusCode, 400);
  assert.equal((await call('catalogo', 'POST', '/api/catalog', { ...payload, start_date: '2027-02-30' })).statusCode, 400, 'data inexistente');
  const res = await call('catalogo', 'POST', '/api/catalog', payload);
  assert.equal(res.statusCode, 201);
  const item = res.json().item;
  courseId = item.id;
  assert.equal(item.status, 'draft');
  assert.equal(item.start_date, '2027-03-09');
  assert.equal(item.workload_hours, 16);
  const logs = (await db.query(`SELECT action FROM audit_logs WHERE entity_id = $1`, [courseId])).rows;
  assert.deepEqual(logs.map((l) => l.action), ['catalog.created']);
  // Qualquer usuário logado pode ver o catálogo.
  const list = await call('leitor', 'GET', '/api/catalog?kind=course');
  assert.equal(list.statusCode, 200);
  assert.equal(list.json().items.length, 1);
  assert.equal((await call('leitor', 'GET', '/api/catalog?kind=ebook')).json().items.length, 0);
});

test('edição: controle de versão, mudança de situação auditada, arquivados saem da lista padrão', async () => {
  const v1 = (await call('catalogo', 'GET', `/api/catalog/${courseId}`)).json().item;
  const same = await call('catalogo', 'PUT', `/api/catalog/${courseId}`, { version: v1.version, title: v1.title });
  assert.equal(same.json().item.version, v1.version, 'sem mudança real, não gera nova versão');
  const ok = await call('catalogo', 'PUT', `/api/catalog/${courseId}`, { version: v1.version, subtitle: 'Do exame à cirurgia', status: 'active' });
  assert.equal(ok.statusCode, 200);
  assert.equal(ok.json().item.version, v1.version + 1);
  const stale = await call('catalogo', 'PUT', `/api/catalog/${courseId}`, { version: v1.version, subtitle: 'outro' });
  assert.equal(stale.statusCode, 409);
  const log = (await db.query(`SELECT details FROM audit_logs WHERE entity_id = $1 AND action = 'catalog.status_changed'`, [courseId])).rows[0];
  assert.deepEqual([log.details.from, log.details.to], ['draft', 'active']);
});

test('gerar texto: usa só a ficha (sem notas internas), cria rascunho ligado ao curso', async () => {
  ai.calls = [];
  assert.equal((await call('catalogo', 'POST', `/api/catalog/${courseId}/generate`, { piece: 'pagina_vendas', provider: 'anthropic' })).statusCode, 403,
    'só cadastrar não basta: precisa poder usar IA e editar conteúdo');
  const bad = await call('editor', 'POST', `/api/catalog/${courseId}/generate`, { piece: 'nao-existe', provider: 'anthropic' });
  assert.equal(bad.statusCode, 400);
  const res = await call('editor', 'POST', `/api/catalog/${courseId}/generate`, { piece: 'pagina_vendas', provider: 'anthropic', extra: 'Destaque a parte prática.' });
  assert.equal(res.statusCode, 201, res.body);
  const prompt = ai.calls[0]!.prompt;
  assert.match(prompt, /Título: Neurologia da coluna em cães/);
  assert.match(prompt, /Investimento: R\$\s1\.497,00/);
  assert.match(prompt, /Link de compra\/inscrição: não informado/);
  assert.match(prompt, /Destaque a parte prática/);
  assert.doesNotMatch(prompt, /margem secreta/);
  assert.match(ai.calls[0]!.system!, /Nunca invente: depoimentos/);

  const content = (await db.query('SELECT * FROM content_items WHERE id = $1', [res.json().contentId])).rows[0];
  assert.equal(content.type, 'course_page');
  assert.equal(content.status, 'draft');
  assert.equal(content.catalog_item_id, courseId);
  assert.doesNotMatch(content.body, /PONTOS-A-VERIFICAR/);
  assert.match(content.verification_notes, /Conferir o link de compra/);
  const detail = (await call('leitor', 'GET', `/api/catalog/${courseId}`)).json();
  assert.equal(detail.contents.length, 1);
  assert.equal((await call('leitor', 'GET', '/api/catalog')).json().items[0].contents, 1);
  const actions = (await db.query(`SELECT action FROM audit_logs WHERE details->>'contentId' = $1 OR entity_id = $1`, [content.id])).rows.map((r) => r.action);
  assert.ok(actions.includes('catalog.copy_generated') && actions.includes('content.created'));
});

test('[INFORMAÇÃO NECESSÁRIA] bloqueia a aprovação até ser resolvida', async () => {
  const content = (await db.query(`SELECT id, version, body FROM content_items WHERE catalog_item_id = $1`, [courseId])).rows[0];
  assert.equal((await call('editor', 'POST', `/api/content/${content.id}/submit`, {})).statusCode, 200);
  const blocked = await call('admin', 'POST', `/api/content/${content.id}/approve`, { factsChecked: true });
  assert.equal(blocked.statusCode, 400);
  assert.match(blocked.json().error, /1 \[INFORMAÇÃO NECESSÁRIA\]/);
});

test('falha da IA não cria conteúdo; cadastro arquivado não gera textos', async () => {
  const before = (await db.query('SELECT count(*)::int AS n FROM content_items')).rows[0].n;
  ai.fail = true;
  const res = await call('editor', 'POST', `/api/catalog/${courseId}/generate`, { piece: 'posts', provider: 'anthropic' });
  ai.fail = false;
  assert.equal(res.statusCode, 502);
  assert.match(res.json().error, /HTTP 500/);
  assert.equal((await db.query('SELECT count(*)::int AS n FROM content_items')).rows[0].n, before);

  const v = (await call('catalogo', 'GET', `/api/catalog/${courseId}`)).json().item.version;
  await call('catalogo', 'PUT', `/api/catalog/${courseId}`, { version: v, status: 'archived' });
  assert.equal((await call('leitor', 'GET', '/api/catalog')).json().items.length, 0);
  assert.equal((await call('leitor', 'GET', '/api/catalog?status=archived')).json().items.length, 1);
  const arch = await call('editor', 'POST', `/api/catalog/${courseId}/generate`, { piece: 'posts', provider: 'anthropic' });
  assert.equal(arch.statusCode, 409);
});
