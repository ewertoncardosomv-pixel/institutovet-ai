/** Marketing → Buffer (API GraphQL simulada). Contas, textos e imagens são só dados de teste. */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import type { FastifyInstance } from 'fastify';
import { loadConfig } from '../src/config.js';
import { createDb, type Db } from '../src/lib/db.js';
import { runMigrations } from '../src/lib/migrator.js';
import { buildServer } from '../src/server.js';
import { Orchestrator } from '../src/ai/orchestrator.js';
import { hashPassword } from '../src/lib/passwords.js';
import type { AIProvider } from '../src/ai/types.js';
import { buildCreatePostInput, checkImageUrl, validateForService } from '../src/integrations/buffer.js';

const DATABASE_URL = process.env.TEST_DATABASE_URL;
if (!DATABASE_URL) throw new Error('Defina TEST_DATABASE_URL para rodar os testes.');
const KEY = 'chave-buffer-de-teste';

const calls: { query: string; variables: Record<string, unknown>; auth: string | null }[] = [];
const remote = new Map<string, { status: string; dueAt: string | null; sentAt: string | null; externalLink: string | null }>();
let nextError: string | null = null;
const fakeFetch = (async (input: string | URL | Request, init?: RequestInit) => {
  assert.equal(String(input), 'https://api.buffer.com');
  const { query, variables } = JSON.parse(String(init!.body)) as { query: string; variables: Record<string, unknown> };
  calls.push({ query, variables, auth: new Headers(init!.headers).get('authorization') });
  if (new Headers(init!.headers).get('authorization') !== `Bearer ${KEY}`) return Response.json({ errors: [{ message: 'Unauthorized' }] }, { status: 401 });
  if (query.includes('account')) return Response.json({ data: { account: { organizations: [{ id: 'org1', name: 'Org teste' }] } } });
  if (query.includes('channels(')) {
    return Response.json({ data: { channels: [
      { id: 'ch-ig', name: 'teste.instagram', service: 'instagram', avatar: '', isDisconnected: false, isLocked: false },
      { id: 'ch-li', name: 'teste.linkedin', service: 'linkedin', avatar: '', isDisconnected: false, isLocked: false },
      { id: 'ch-off', name: 'teste.desligado', service: 'facebook', avatar: '', isDisconnected: true, isLocked: false },
    ] } });
  }
  if (query.includes('createPost')) {
    if (nextError) { const m = nextError; nextError = null; return Response.json({ data: { createPost: { __typename: 'InvalidInputError', message: m } } }); }
    const input = variables.input as Record<string, unknown>;
    const id = `bp${remote.size + 1}`;
    const p = { status: input.mode === 'shareNow' ? 'sending' : 'scheduled', dueAt: (input.dueAt as string) ?? '2030-01-01T12:00:00.000Z', sentAt: null, externalLink: null };
    remote.set(id, p);
    return Response.json({ data: { createPost: { __typename: 'PostActionSuccess', post: { id, ...p, error: null } } } });
  }
  if (query.includes('post(input')) {
    const p = remote.get(variables.id as string);
    if (!p) return Response.json({ errors: [{ message: 'Post not found' }] });
    return Response.json({ data: { post: { id: variables.id, ...p, error: null } } });
  }
  if (query.includes('deletePost')) {
    remote.delete(variables.id as string);
    return Response.json({ data: { deletePost: { __typename: 'DeletePostSuccess' } } });
  }
  return new Response('?', { status: 400 });
}) as typeof fetch;

let db: Db;
let app: FastifyInstance;
const cookies: Record<string, string> = {};
const call = (who: string, method: string, url: string, payload?: unknown) =>
  app.inject({ method: method as 'GET', url: `/api/marketing${url}`, headers: { cookie: cookies[who]! }, payload: payload as object });

async function makePost(opts: { approved: boolean; body?: string }) {
  const c = await db.query<{ id: string }>(
    `INSERT INTO content_items (type, status, title, body) VALUES ('social_post', $1, '[TESTE] post', $2) RETURNING id`,
    [opts.approved ? 'approved' : 'draft', opts.body ?? '[TESTE] Texto aprovado do post.']);
  const p = await db.query<{ id: string }>(
    `INSERT INTO marketing_posts (channel, planned_date, topic, status, content_item_id) VALUES ('instagram', CURRENT_DATE, '[TESTE] tema', 'in_production', $1) RETURNING id`,
    [c.rows[0]!.id]);
  return p.rows[0]!.id;
}
const version = async (id: string) => (await db.query<{ version: number }>('SELECT version FROM marketing_posts WHERE id = $1', [id])).rows[0]!.version;

before(async () => {
  db = createDb(DATABASE_URL);
  await db.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public;');
  await runMigrations(db, () => {});
  const config = loadConfig({ NODE_ENV: 'test', DATABASE_URL, JWT_SECRET: 's'.repeat(40), BUFFER_API_KEY: KEY } as NodeJS.ProcessEnv);
  const providers = new Map<string, AIProvider>();
  app = await buildServer({ config, db, providers, orchestrator: new Orchestrator(db, providers), fetchFn: fakeFetch });
  const hash = await hashPassword('senha-teste-123');
  for (const [name, superadmin, perms] of [['admin', true, []], ['editor', false, ['marketing.edit']]] as [string, boolean, string[]][]) {
    const { rows } = await db.query<{ id: string }>(`INSERT INTO users (name, email, password_hash, is_superadmin) VALUES ($1, $2, $3, $4) RETURNING id`, [name, `${name}@t.local`, hash, superadmin]);
    for (const p of perms) await db.query('INSERT INTO user_permissions VALUES ($1, $2)', [rows[0]!.id, p]);
    const login = await app.inject({ method: 'POST', url: '/api/auth/login', payload: { email: `${name}@t.local`, password: 'senha-teste-123' } });
    cookies[name] = `ivai_session=${login.cookies.find((c) => c.name === 'ivai_session')!.value}`;
  }
});

after(async () => { await app?.close(); await db?.end(); });

test('input do createPost segue o formato documentado; regras de cada rede', () => {
  const ig = buildCreatePostInput({ channelId: 'c', service: 'instagram', text: 'Olá', mode: 'addToQueue', imageUrl: 'https://x.org/a.jpg' });
  assert.deepEqual(ig.assets, [{ image: { url: 'https://x.org/a.jpg' } }]);
  assert.deepEqual(ig.metadata, { instagram: { type: 'post', shouldShareToFeed: true } });
  assert.equal(ig.schedulingType, 'automatic');
  assert.equal('dueAt' in ig, false);
  const li = buildCreatePostInput({ channelId: 'c', service: 'linkedin', text: 'Olá', mode: 'customScheduled', dueAt: '2030-01-01T09:00:00-03:00' });
  assert.equal(li.dueAt, '2030-01-01T12:00:00.000Z', 'horário convertido para UTC');
  assert.equal('metadata' in li, false);
  assert.match(validateForService('instagram', 'texto', null)!, /não aceita post só com texto/);
  assert.equal(validateForService('linkedin', 'texto', null), null);
  assert.match(validateForService('instagram', 'x'.repeat(2201), 'https://x.org/a.jpg')!, /limite/);
  assert.match(checkImageUrl('http://x.org/a.jpg')!, /https/);
  assert.match(checkImageUrl('https://192.168.0.10/a.jpg')!, /público/);
  assert.equal(checkImageUrl('https://institutovet-site.pages.dev/img/a.jpg'), null);
});

test('permissão própria para publicar e teste da integração', async () => {
  assert.equal((await call('editor', 'GET', '/buffer/channels')).statusCode, 403, 'planejar não dá direito a publicar');
  const r = await call('admin', 'GET', '/buffer/channels');
  assert.equal(r.statusCode, 200);
  assert.deepEqual(r.json().channels.map((c: { id: string; usable: boolean }) => [c.id, c.usable]), [['ch-ig', true], ['ch-li', true], ['ch-off', false]]);
  const t = await app.inject({ method: 'POST', url: '/api/integrations/buffer/test', headers: { cookie: cookies.admin! } });
  assert.equal(t.statusCode, 200);
  assert.equal(t.json().test.ok, true);
  assert.match(t.json().test.message, /2 de 3 canal/);
  assert.ok(calls.every((c) => c.auth === `Bearer ${KEY}`), 'chave só no cabeçalho');
  assert.ok(calls.every((c) => !JSON.stringify(c.variables).includes(KEY)));
});

test('só envia texto aprovado e sem marcações; Instagram exige imagem; rede desconectada é recusada', async () => {
  const draft = await makePost({ approved: false });
  let r = await call('admin', 'POST', `/posts/${draft}/buffer`, { version: await version(draft), channelId: 'ch-li', mode: 'addToQueue' });
  assert.equal(r.statusCode, 409); assert.match(r.json().error, /não foi aprovado/);

  const marked = await makePost({ approved: true, body: '[TESTE] Curso com [INFORMAÇÃO NECESSÁRIA: carga horária].' });
  r = await call('admin', 'POST', `/posts/${marked}/buffer`, { version: await version(marked), channelId: 'ch-li', mode: 'addToQueue' });
  assert.equal(r.statusCode, 409); assert.match(r.json().error, /INFORMAÇÃO NECESSÁRIA/);

  const ok = await makePost({ approved: true });
  r = await call('admin', 'POST', `/posts/${ok}/buffer`, { version: await version(ok), channelId: 'ch-ig', mode: 'addToQueue' });
  assert.equal(r.statusCode, 400); assert.match(r.json().error, /Instagram não aceita/);
  r = await call('admin', 'POST', `/posts/${ok}/buffer`, { version: await version(ok), channelId: 'ch-off', mode: 'addToQueue' });
  assert.equal(r.statusCode, 409); assert.match(r.json().error, /desconectado/);
  r = await call('admin', 'POST', `/posts/${ok}/buffer`, { version: await version(ok), channelId: 'ch-li', mode: 'customScheduled', dueAt: new Date(Date.now() + 60_000).toISOString() });
  assert.equal(r.statusCode, 400); assert.match(r.json().error, /5 minutos/);
  assert.equal(calls.filter((c) => c.query.includes('createPost')).length, 0, 'nada chegou ao Buffer');
});

test('envio agendado, sem duplicar, situação "enviado" vira publicado, remoção e erro do Buffer', async () => {
  const id = await makePost({ approved: true });
  const due = new Date(Date.now() + 3 * 3600_000).toISOString();
  let r = await call('admin', 'POST', `/posts/${id}/buffer`, { version: await version(id), channelId: 'ch-ig', mode: 'customScheduled', dueAt: due, imageUrl: 'https://institutovet-site.pages.dev/img/teste.jpg', instagramType: 'post' });
  assert.equal(r.statusCode, 200, r.body);
  const sentInput = calls.filter((c) => c.query.includes('createPost')).at(-1)!.variables.input as Record<string, unknown>;
  assert.equal(sentInput.text, '[TESTE] Texto aprovado do post.');
  assert.equal(sentInput.mode, 'customScheduled');
  let row = (await db.query('SELECT * FROM marketing_posts WHERE id = $1', [id])).rows[0];
  assert.equal(row.buffer_status, 'scheduled'); assert.equal(row.status, 'ready'); assert.equal(row.buffer_channel_name, 'teste.instagram');
  assert.equal(row.buffer_sent_text, '[TESTE] Texto aprovado do post.');

  r = await call('admin', 'POST', `/posts/${id}/buffer`, { version: await version(id), channelId: 'ch-li', mode: 'addToQueue' });
  assert.equal(r.statusCode, 409, 'não manda duas vezes'); assert.match(r.json().error, /já está no Buffer/);

  // O Buffer publicou: a atualização marca como publicado, com o link do post.
  const bp = row.buffer_post_id as string;
  remote.set(bp, { ...remote.get(bp)!, status: 'sent', sentAt: '2030-01-01T12:00:05.000Z', externalLink: 'https://www.instagram.com/p/TESTE/' });
  r = await call('admin', 'POST', '/buffer/sync');
  assert.equal(r.json().updated, 1);
  row = (await db.query('SELECT * FROM marketing_posts WHERE id = $1', [id])).rows[0];
  assert.equal(row.status, 'published'); assert.equal(row.published_url, 'https://www.instagram.com/p/TESTE/');
  r = await call('admin', 'DELETE', `/posts/${id}/buffer`);
  assert.equal(r.statusCode, 409, 'publicado não se remove pelo Buffer');

  // Agendado e depois removido: pode ser enviado de novo.
  const id2 = await makePost({ approved: true });
  r = await call('admin', 'POST', `/posts/${id2}/buffer`, { version: await version(id2), channelId: 'ch-li', mode: 'addToQueue' });
  assert.equal(r.statusCode, 200);
  r = await call('admin', 'DELETE', `/posts/${id2}/buffer`);
  assert.equal(r.statusCode, 200);
  row = (await db.query('SELECT * FROM marketing_posts WHERE id = $1', [id2])).rows[0];
  assert.equal(row.buffer_status, 'removed'); assert.equal(row.buffer_post_id, null);

  nextError = 'Failed to fetch image dimensions';
  r = await call('admin', 'POST', `/posts/${id2}/buffer`, { version: await version(id2), channelId: 'ch-ig', mode: 'addToQueue', imageUrl: 'https://x.org/quebrada.jpg' });
  assert.equal(r.statusCode, 502); assert.match(r.json().error, /Failed to fetch image dimensions/);
  const audits = (await db.query(`SELECT action FROM audit_logs WHERE action LIKE 'marketing.buffer%' ORDER BY id`)).rows.map((x) => x.action);
  assert.deepEqual(audits, ['marketing.buffer_sent', 'marketing.buffer_sent', 'marketing.buffer_removed', 'marketing.buffer_failed']);
});

test('texto feito no Console pode ser usado num post do calendário (uma vez só, só tipo post)', async () => {
  const content = (await db.query<{ id: string }>(`INSERT INTO content_items (type, status, title, body) VALUES ('social_post', 'approved', '[TESTE] feito no Console', '[TESTE] legenda') RETURNING id`)).rows[0]!.id;
  const article = (await db.query<{ id: string }>(`INSERT INTO content_items (type, status, title, body) VALUES ('article', 'approved', '[TESTE] artigo', 'x') RETURNING id`)).rows[0]!.id;
  const mk = async () => (await db.query<{ id: string }>(`INSERT INTO marketing_posts (channel, planned_date, topic, status) VALUES ('instagram', CURRENT_DATE, '[TESTE] sem texto', 'idea') RETURNING id`)).rows[0]!.id;
  const p1 = await mk(); const p2 = await mk();
  const opts = await call('admin', 'GET', `/posts/${p1}/content-options`);
  assert.ok(opts.json().items.some((i: { id: string }) => i.id === content));
  assert.ok(!opts.json().items.some((i: { id: string }) => i.id === article), 'artigo não aparece');
  let r = await call('admin', 'POST', `/posts/${p1}/link-content`, { version: await version(p1), contentId: article });
  assert.equal(r.statusCode, 400);
  r = await call('admin', 'POST', `/posts/${p1}/link-content`, { version: await version(p1), contentId: content });
  assert.equal(r.statusCode, 200, r.body);
  assert.equal(r.json().post.content_item_id, content);
  assert.equal(r.json().post.status, 'in_production');
  assert.equal(r.json().post.content_status, 'approved');
  r = await call('admin', 'POST', `/posts/${p2}/link-content`, { version: await version(p2), contentId: content });
  assert.equal(r.statusCode, 409, 'o mesmo texto não vai para dois posts');
  assert.ok(!(await call('admin', 'GET', `/posts/${p2}/content-options`)).json().items.some((i: { id: string }) => i.id === content));
  // Ligado e aprovado: já pode seguir para o Buffer.
  r = await call('admin', 'POST', `/posts/${p1}/buffer`, { version: await version(p1), channelId: 'ch-li', mode: 'addToQueue' });
  assert.equal(r.statusCode, 200, r.body);
});
