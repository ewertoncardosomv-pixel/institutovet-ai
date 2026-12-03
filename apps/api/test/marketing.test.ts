/**
 * Testes do módulo de marketing e redes sociais (Etapa 8) contra PostgreSQL real, com IA dublê.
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
import { parsePlan, weeksBetween, type PlanMaterial } from '../src/marketing/plan.js';

const DATABASE_URL = process.env.TEST_DATABASE_URL;
if (!DATABASE_URL) throw new Error('Defina TEST_DATABASE_URL para rodar os testes.');

class Stub implements AIProvider {
  readonly id = 'anthropic'; readonly label = 'Claude'; readonly vendor = 'T'; readonly defaultModel = 'm';
  calls: GenerateInput[] = [];
  reply = '';
  isConfigured() { return true; }
  async generate(input: GenerateInput) {
    this.calls.push(input);
    return { text: this.reply, model: 'm', inputTokens: 1, outputTokens: 1 };
  }
  async listModels() { return []; }
}
const ai = new Stub();

let db: Db;
let app: FastifyInstance;
const cookies: Record<string, string> = {};
const ids: Record<string, string> = {};
const call = (who: string, method: string, url: string, payload?: unknown) =>
  app.inject({ method: method as 'GET', url: `/api/marketing${url}`, headers: { cookie: cookies[who]! }, payload: payload as object });

// ---------------------------------------------------------------- validação do calendário

const material: PlanMaterial = {
  catalog: [{ code: 'C1', id: 'cat-1', kind: 'course', title: 'Curso', status: 'active', start_date: '2027-03-10' }],
  trends: [{ code: 'T1', requestId: 'req-1', index: 2, title: 'Tendência', evidence: 'fraca', report: 'Neuro' }],
  articles: [{ code: 'A1', id: 'art-1', title: 'Artigo' }],
};
const input = { start: '2027-03-01', end: '2027-03-14', channels: [{ channel: 'instagram' as const, perWeek: 2 }], objectives: '' };

test('weeksBetween conta semanas iniciadas', () => {
  assert.equal(weeksBetween('2027-03-01', '2027-03-07'), 1);
  assert.equal(weeksBetween('2027-03-01', '2027-03-08'), 2);
  assert.equal(weeksBetween('2027-03-01', '2027-03-01'), 1);
});

test('parsePlan: descarta data fora do período, canal não pedido, divulgação após o início e excesso; liga o material certo', () => {
  const posts = [
    { data: '2027-03-02', canal: 'instagram', tema: 'Divulgação do curso', objetivo: 'divulgar curso', base: 'C1' },
    { data: '2027-03-12', canal: 'instagram', tema: 'Inscrições abertas', objetivo: 'divulgar curso', base: 'C1' }, // depois do início
    { data: '2027-03-12', canal: 'Instagram', tema: 'Educativo sobre o tema do curso', objetivo: 'educar', base: 'C1' }, // educativo pode
    { data: '2027-03-03', canal: 'instagram', tema: 'Discussão de estudo', objetivo: 'educar', base: 'T1' },
    { data: '2027-03-04', canal: 'instagram', tema: 'Resumo do artigo', objetivo: 'levar ao site', base: 'a1' },
    { data: '2027-04-01', canal: 'instagram', tema: 'Fora do período', base: null },
    { data: '2027-03-05', canal: 'tiktok', tema: 'Canal não pedido', base: null },
    { data: '2027-03-06', canal: 'instagram', tema: 'Base inventada', base: 'C9' },
    { data: '2027-03-07', canal: 'instagram', tema: 'Excesso', base: null },
    { data: '2027-03-08', canal: 'instagram', tema: '' },
  ];
  const r = parsePlan(JSON.stringify({ posts }), input, material);
  assert.equal(r.posts.length, 4, 'limite: 2 por semana × 2 semanas');
  assert.deepEqual(r.posts.map((p) => p.planned_date), ['2027-03-02', '2027-03-03', '2027-03-04', '2027-03-12'], 'educativo sobre o curso pode ser depois do início');
  assert.equal(r.posts[0]!.catalog_item_id, 'cat-1');
  assert.deepEqual([r.posts[1]!.trend_request_id, r.posts[1]!.trend_index], ['req-1', 2]);
  assert.equal(r.posts[2]!.article_id, 'art-1');
  assert.equal(r.posts[3]!.catalog_item_id, 'cat-1');
  const w = r.warnings.join(' | ');
  assert.match(w, /1 sugestão\(ões\) com data fora/);
  assert.match(w, /1 sugestão\(ões\) em canais não escolhidos/);
  assert.match(w, /1 referência\(s\) a material inexistente/);
  assert.match(w, /1 divulgação\(ões\) de curso marcadas para depois do início/);
  assert.match(w, /2 sugestão\(ões\) acima da quantidade/);
  assert.throws(() => parsePlan('texto solto', input, material), /formato esperado/);
  assert.throws(() => parsePlan('{"posts":[{"data":"2030-01-01","canal":"instagram","tema":"x"}]}', input, material), /Nenhuma sugestão válida/);
});

// ---------------------------------------------------------------- rotas

before(async () => {
  db = createDb(DATABASE_URL);
  await db.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public;');
  await runMigrations(db, () => {});
  const config = loadConfig({ NODE_ENV: 'test', DATABASE_URL, JWT_SECRET: 'm'.repeat(40) } as NodeJS.ProcessEnv);
  const providers = new Map<string, AIProvider>([[ai.id, ai]]);
  app = await buildServer({ config, db, providers, orchestrator: new Orchestrator(db, providers) });
  const hash = await hashPassword('senha-teste-123');
  for (const [name, superadmin, perms] of [
    ['admin', true, []], ['mkt', false, ['marketing.edit', 'ai.use', 'content.edit']], ['leitor', false, []],
  ] as [string, boolean, string[]][]) {
    const { rows } = await db.query<{ id: string }>(`INSERT INTO users (name, email, password_hash, is_superadmin) VALUES ($1, $2, $3, $4) RETURNING id`, [name, `${name}@t.local`, hash, superadmin]);
    ids[name] = rows[0]!.id;
    for (const p of perms) await db.query('INSERT INTO user_permissions VALUES ($1, $2)', [rows[0]!.id, p]);
    const login = await app.inject({ method: 'POST', url: '/api/auth/login', payload: { email: `${name}@t.local`, password: 'senha-teste-123' } });
    cookies[name] = `ivai_session=${login.cookies.find((c) => c.name === 'ivai_session')!.value}`;
  }
  // Material real do sistema: um curso, uma pesquisa de tendências concluída e um artigo aprovado.
  ids.course = (await db.query<{ id: string }>(
    `INSERT INTO catalog_items (kind, title, summary, start_date, status, price_cents, internal_notes) VALUES ('course', 'Neurologia da coluna', 'Resumo do curso', '2027-03-20', 'active', 99000, 'segredo interno') RETURNING id`,
  )).rows[0]!.id;
  const report = {
    resumo: 'r', lacunas: [], avisos: [], fontes: [],
    tendencias: [{ titulo: 'Metabolômica na epilepsia', descricao: 'Estudo preliminar.', por_que_agora: 'Publicado em nov.', evidencia: 'fraca', relevancia_brasil: 'não avaliado', fontes: [{ id: 'S1', url: 'https://pmc.example/estudo', title: 'Estudo PMC' }], encontrada_por: ['anthropic'], ideias: { artigo: '', curso: '', post: '' } }],
  };
  ids.trend = (await db.query<{ id: string }>(
    `INSERT INTO ai_requests (user_id, mode, title, prompt, status, report) VALUES ($1, 'research', 'Tendências: Neuro', 'x', 'completed', $2) RETURNING id`, [ids.admin, JSON.stringify(report)],
  )).rows[0]!.id;
  ids.article = (await db.query<{ id: string }>(
    `INSERT INTO content_items (type, status, title, body) VALUES ('article', 'approved', 'Hérnia de disco em cães', 'Corpo do artigo aprovado.') RETURNING id`,
  )).rows[0]!.id;
  await db.query(`INSERT INTO content_items (type, status, title, body) VALUES ('article', 'draft', 'Rascunho não aprovado', 'x')`);
});

after(async () => {
  await app?.close();
  await db?.end();
});

test('opções: lista só material válido (sem arquivados, só artigos aprovados, só pesquisas concluídas)', async () => {
  const r = (await call('leitor', 'GET', '/options')).json();
  assert.equal(r.channels.length, 9);
  assert.equal(r.material.catalog.length, 1);
  assert.equal(r.material.trends[0].title, 'Metabolômica na epilepsia');
  assert.deepEqual(r.material.articles.map((a: { title: string }) => a.title), ['Hérnia de disco em cães']);
});

test('planejar com IA: valida pedido, manda o material com códigos e cria os posts como ideia', async () => {
  const body = { start: '2027-03-01', end: '2027-03-14', channels: [{ channel: 'instagram', perWeek: 2 }, { channel: 'linkedin', perWeek: 1 }], objectives: 'Lotar o curso de março', provider: 'anthropic' };
  assert.equal((await call('leitor', 'POST', '/plan', body)).statusCode, 403);
  assert.equal((await call('mkt', 'POST', '/plan', { ...body, end: '2027-02-01' })).statusCode, 400);
  assert.equal((await call('mkt', 'POST', '/plan', { ...body, end: '2027-06-01' })).statusCode, 400);
  assert.equal((await call('mkt', 'POST', '/plan', { ...body, channels: [{ channel: 'instagram', perWeek: 1 }, { channel: 'instagram', perWeek: 2 }] })).statusCode, 400);

  ai.calls = [];
  ai.reply = JSON.stringify({ posts: [
    { data: '2027-03-02', canal: 'instagram', tema: 'Por que estudar neurologia da coluna', objetivo: 'divulgar curso', formato: 'carrossel', abordagem: 'pergunta', base: 'C1' },
    { data: '2027-03-04', canal: 'linkedin', tema: 'O que um estudo preliminar permite concluir', objetivo: 'educar', formato: 'texto', base: 'T1' },
    { data: '2027-03-09', canal: 'instagram', tema: 'Hérnia de disco: sinais de alerta', objetivo: 'levar ao site', formato: 'reels', base: 'A1' },
    { data: '2027-03-30', canal: 'instagram', tema: 'fora', base: null },
  ] });
  const res = await call('mkt', 'POST', '/plan', body);
  assert.equal(res.statusCode, 201, res.body);
  assert.equal(res.json().created, 3);
  assert.equal(res.json().warnings.length, 1);
  const prompt = ai.calls[0]!.prompt;
  assert.match(prompt, /C1: Curso "Neurologia da coluna" — à venda, início em 2027-03-20/);
  assert.match(prompt, /T1: "Metabolômica na epilepsia" — evidência fraca/);
  assert.match(prompt, /A1: "Hérnia de disco em cães"/);
  assert.doesNotMatch(prompt, /Rascunho não aprovado/);
  assert.match(prompt, /Lotar o curso de março/);

  const list = (await call('leitor', 'GET', '/posts?from=2027-03-01&to=2027-03-31')).json().posts;
  assert.equal(list.length, 3);
  assert.ok(list.every((p: { status: string; plan_request_id: string }) => p.status === 'idea' && p.plan_request_id === res.json().requestId));
  assert.equal(list[0].catalog_title, 'Neurologia da coluna');
  assert.equal(list[1].trend_title, 'Metabolômica na epilepsia');
  assert.equal(list[2].article_title, 'Hérnia de disco em cães');
  assert.equal((await call('leitor', 'GET', '/posts?from=2027-03-01&to=2027-03-31&channel=linkedin')).json().posts.length, 1);
  ids.posts = list.map((p: { id: string }) => p.id).join(',');

  ai.reply = 'não sei';
  const bad = await call('mkt', 'POST', '/plan', body);
  assert.equal(bad.statusCode, 502);
  assert.equal((await call('leitor', 'GET', '/posts?from=2027-03-01&to=2027-03-31')).json().posts.length, 3, 'resposta ruim não cria nada');
});

test('gerar texto: usa só o material ligado ao post e cria rascunho na Central de Conteúdo', async () => {
  const [coursePost, trendPost] = ids.posts!.split(',');
  ai.calls = [];
  ai.reply = 'Texto do post [INFORMAÇÃO NECESSÁRIA: link]\n---PONTOS-A-VERIFICAR---\n- link';
  const res = await call('mkt', 'POST', `/posts/${coursePost}/generate`, { provider: 'anthropic' });
  assert.equal(res.statusCode, 201, res.body);
  const p1 = ai.calls[0]!.prompt;
  assert.match(p1, /Canal: Instagram/);
  assert.match(p1, /Título: Neurologia da coluna/);
  assert.match(p1, /Investimento: R\$\s990,00/);
  assert.doesNotMatch(p1, /segredo interno/);
  assert.match(ai.calls[0]!.system!, /só podem vir do MATERIAL DE BASE/);
  assert.equal(res.json().post.status, 'in_production');
  assert.equal(res.json().post.content_status, 'draft');
  const content = (await db.query('SELECT type, catalog_item_id, verification_notes, body FROM content_items WHERE id = $1', [res.json().contentId])).rows[0];
  assert.equal(content.type, 'social_post');
  assert.equal(content.catalog_item_id, ids.course);
  assert.equal(content.verification_notes, '- link');
  assert.equal((await call('mkt', 'POST', `/posts/${coursePost}/generate`, { provider: 'anthropic' })).statusCode, 409, 'não duplica texto');

  const res2 = await call('mkt', 'POST', `/posts/${trendPost}/generate`, { provider: 'anthropic' });
  assert.equal(res2.statusCode, 201);
  const p2 = ai.calls[1]!.prompt;
  assert.match(p2, /Nível de evidência: fraca/);
  assert.match(p2, /Estudo PMC — https:\/\/pmc\.example\/estudo/);
  assert.match(p2, /Canal: LinkedIn/);
});

test('situação: pronto/publicado só com texto aprovado; publicado exige endereço; tudo auditado', async () => {
  const [coursePost, , articlePost] = ids.posts!.split(',');
  let post = (await call('leitor', 'GET', '/posts?from=2027-03-01&to=2027-03-31')).json().posts.find((p: { id: string }) => p.id === coursePost);
  const blocked = await call('mkt', 'PUT', `/posts/${coursePost}`, { version: post.version, status: 'ready' });
  assert.equal(blocked.statusCode, 409);
  assert.match(blocked.json().error, /ainda não foi aprovado/);
  const noText = (await call('leitor', 'GET', '/posts?from=2027-03-01&to=2027-03-31')).json().posts.find((p: { id: string }) => p.id === articlePost);
  assert.equal((await call('mkt', 'PUT', `/posts/${articlePost}`, { version: noText.version, status: 'published', published_url: 'https://instagram.com/p/x' })).statusCode, 409);

  await db.query(`UPDATE content_items SET status = 'approved' WHERE id = $1`, [post.content_item_id]);
  const ready = await call('mkt', 'PUT', `/posts/${coursePost}`, { version: post.version, status: 'ready' });
  assert.equal(ready.statusCode, 200, ready.body);
  post = ready.json().post;
  assert.equal((await call('mkt', 'PUT', `/posts/${coursePost}`, { version: post.version, status: 'published' })).statusCode, 400);
  assert.equal((await call('mkt', 'PUT', `/posts/${coursePost}`, { version: post.version, status: 'published', published_url: 'instagram' })).statusCode, 400);
  const pub = await call('mkt', 'PUT', `/posts/${coursePost}`, { version: post.version, status: 'published', published_url: 'https://instagram.com/p/abc' });
  assert.equal(pub.statusCode, 200);
  assert.ok(pub.json().post.published_at);
  assert.equal((await call('mkt', 'PUT', `/posts/${coursePost}`, { version: post.version, topic: 'velho' })).statusCode, 409, 'versão antiga');
  assert.equal((await call('mkt', 'POST', `/posts/${coursePost}/generate`, { provider: 'anthropic' })).statusCode, 409);

  const logs = (await db.query(`SELECT action, details FROM audit_logs WHERE entity_id = $1 ORDER BY id`, [coursePost])).rows;
  assert.deepEqual(logs.map((l) => l.action), ['marketing.text_generated', 'marketing.post_status', 'marketing.post_status']);
  assert.equal(logs[2].details.url, 'https://instagram.com/p/abc');
});

test('post manual: criar e editar exige permissão de marketing', async () => {
  const payload = { channel: 'whatsapp', planned_date: '2027-03-15', topic: 'Lembrete do curso', catalog_item_id: ids.course };
  assert.equal((await call('leitor', 'POST', '/posts', payload)).statusCode, 403);
  assert.equal((await call('mkt', 'POST', '/posts', { ...payload, channel: 'orkut' })).statusCode, 400);
  const res = await call('mkt', 'POST', '/posts', payload);
  assert.equal(res.statusCode, 201);
  assert.equal(res.json().post.status, 'idea');
  assert.equal(res.json().post.catalog_title, 'Neurologia da coluna');
  const upd = await call('mkt', 'PUT', `/posts/${res.json().post.id}`, { version: 1, planned_date: '2027-03-16', status: 'cancelled' });
  assert.equal(upd.statusCode, 200);
  assert.deepEqual([upd.json().post.planned_date, upd.json().post.status], ['2027-03-16', 'cancelled']);
});
