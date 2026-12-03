/** Carrossel do post: geração em segundo plano, falha por slide e aprovação conjunta. Gerador simulado. */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { FastifyInstance } from 'fastify';
import { loadConfig } from '../src/config.js';
import { createDb, type Db } from '../src/lib/db.js';
import { runMigrations } from '../src/lib/migrator.js';
import { buildServer } from '../src/server.js';
import { Orchestrator } from '../src/ai/orchestrator.js';
import { hashPassword } from '../src/lib/passwords.js';
import type { AIProvider } from '../src/ai/types.js';
import { ImageError } from '../src/integrations/image.js';
import { setImageGeneratorForTests } from '../src/routes/marketing-image.js';

const DATABASE_URL = process.env.TEST_DATABASE_URL;
if (!DATABASE_URL) throw new Error('Defina TEST_DATABASE_URL para rodar os testes.');
const PNG = Buffer.from('89504e470d0a1a0a', 'hex');

let db: Db;
let app: FastifyInstance;
let cookie: string;
const call = (method: string, url: string, payload?: unknown) =>
  app.inject({ method: method as 'GET', url: `/api/marketing${url}`, headers: { cookie }, payload: payload as object });

async function makePost() {
  const c = await db.query<{ id: string }>(
    `INSERT INTO content_items (type, status, title, body) VALUES ('social_post', 'approved', '[TESTE] carrossel', '[TESTE] Texto do carrossel.') RETURNING id`);
  const p = await db.query<{ id: string }>(
    `INSERT INTO marketing_posts (channel, planned_date, topic, status, content_item_id) VALUES ('instagram', CURRENT_DATE, '[TESTE] tema', 'in_production', $1) RETURNING id`,
    [c.rows[0]!.id]);
  return p.rows[0]!.id;
}
const version = async (id: string) => (await db.query<{ version: number }>('SELECT version FROM marketing_posts WHERE id = $1', [id])).rows[0]!.version;

/** Espera o segundo plano terminar (nenhum slide pendente). */
async function waitDone(id: string) {
  for (let i = 0; i < 100; i++) {
    const r = await call('GET', `/posts/${id}/carousel`);
    if (!r.json().slides.some((s: { status: string }) => s.status === 'pending')) return r.json();
    await new Promise((res) => setTimeout(res, 20));
  }
  throw new Error('segundo plano não terminou');
}

before(async () => {
  const mediaDir = await mkdtemp(path.join(tmpdir(), 'ivai-carrossel-'));
  db = createDb(DATABASE_URL);
  await db.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public;');
  await runMigrations(db, () => {});
  const config = loadConfig({ NODE_ENV: 'test', DATABASE_URL, JWT_SECRET: 's'.repeat(40), STUDIO_MEDIA_DIR: mediaDir } as NodeJS.ProcessEnv);
  const providers = new Map<string, AIProvider>();
  app = await buildServer({ config, db, providers, orchestrator: new Orchestrator(db, providers) });
  const hash = await hashPassword('senha-teste-123');
  await db.query(`INSERT INTO users (name, email, password_hash, is_superadmin) VALUES ('admin', 'admin@t.local', $1, true)`, [hash]);
  const login = await app.inject({ method: 'POST', url: '/api/auth/login', payload: { email: 'admin@t.local', password: 'senha-teste-123' } });
  cookie = `ivai_session=${login.cookies.find((c) => c.name === 'ivai_session')!.value}`;
});

after(async () => { setImageGeneratorForTests(null); await app?.close(); await db?.end(); });

test('pedido de 1 slide é recusado; de 2 a 10 aceito', async () => {
  const id = await makePost();
  assert.equal((await call('POST', `/posts/${id}/carousel`, { version: await version(id), slides: ['só um'] })).statusCode, 400);
});

test('gera todos os slides em segundo plano e mostra cada um', async () => {
  const id = await makePost();
  const prompts: string[] = [];
  setImageGeneratorForTests(async (p) => { prompts.push(p); return PNG; });
  const r = await call('POST', `/posts/${id}/carousel`, { version: await version(id), slides: ['Sinais de dor', 'Repouso', 'Quando procurar o veterinário'] });
  assert.equal(r.statusCode, 202);
  const done = await waitDone(id);
  assert.deepEqual(done.slides.map((s: { status: string }) => s.status), ['ready', 'ready', 'ready']);
  assert.ok(done.slides[0].url.includes('/image?v=marketing/'));
  assert.ok(prompts.some((p) => p.includes('Slide 2 de 3: Repouso')));
  assert.ok(prompts.every((p) => p.includes('Mesmo estilo visual')));
  const img = await app.inject({ method: 'GET', url: done.slides[0].url, headers: { cookie } });
  assert.equal(img.statusCode, 200);
  assert.deepEqual(img.rawPayload, PNG);
});

test('um slide com falha fica marcado, e a aprovação fica bloqueada', async () => {
  const id = await makePost();
  setImageGeneratorForTests(async (p) => {
    if (p.includes('Slide 2 de 3')) throw new ImageError('A OpenAI recusou o pedido (código 400): conteúdo bloqueado.');
    return PNG;
  });
  await call('POST', `/posts/${id}/carousel`, { version: await version(id), slides: ['Primeiro slide', 'Segundo slide', 'Terceiro slide'] });
  const done = await waitDone(id);
  assert.deepEqual(done.slides.map((s: { status: string }) => s.status), ['ready', 'error', 'ready']);
  assert.match(done.slides[1].error, /conteúdo bloqueado/);
  const ap = await call('POST', `/posts/${id}/carousel/approve`, { version: await version(id) });
  assert.equal(ap.statusCode, 409);
});

test('com todos prontos, aprova o carrossel inteiro', async () => {
  const id = await makePost();
  setImageGeneratorForTests(async () => PNG);
  await call('POST', `/posts/${id}/carousel`, { version: await version(id), slides: ['Slide um', 'Slide dois'] });
  await waitDone(id);
  const ap = await call('POST', `/posts/${id}/carousel/approve`, { version: await version(id) });
  assert.equal(ap.statusCode, 200);
  const g = await call('GET', `/posts/${id}/carousel`);
  assert.ok(g.json().approved_at);
});
