/** Vídeo do post: envio de MP4, recusa de arquivo que não é vídeo, prévia e aprovação. */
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

const DATABASE_URL = process.env.TEST_DATABASE_URL;
if (!DATABASE_URL) throw new Error('Defina TEST_DATABASE_URL para rodar os testes.');
const MP4 = Buffer.concat([Buffer.from([0, 0, 0, 0x18]), Buffer.from('ftypmp42'), Buffer.alloc(64, 1)]);

let db: Db;
let app: FastifyInstance;
let cookie: string;
const call = (method: string, url: string, payload?: unknown) =>
  app.inject({ method: method as 'GET', url: `/api/marketing${url}`, headers: { cookie }, payload: payload as object });

async function makePost() {
  const p = await db.query<{ id: string }>(
    `INSERT INTO marketing_posts (channel, planned_date, topic, status) VALUES ('instagram', CURRENT_DATE, '[TESTE] comercial', 'in_production') RETURNING id`);
  return p.rows[0]!.id;
}
const version = async (id: string) => (await db.query<{ version: number }>('SELECT version FROM marketing_posts WHERE id = $1', [id])).rows[0]!.version;

before(async () => {
  const mediaDir = await mkdtemp(path.join(tmpdir(), 'ivai-video-'));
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

after(async () => { await app?.close(); await db?.end(); });

const upload = (id: string, v: number, body: Buffer) => app.inject({
  method: 'POST', url: `/api/marketing/posts/${id}/video?version=${v}`,
  headers: { cookie, 'content-type': 'video/mp4' }, payload: body,
});

test('recusa arquivo que não é MP4', async () => {
  const id = await makePost();
  const r = await upload(id, await version(id), Buffer.from('isto é um texto, não um vídeo ----------'));
  assert.equal(r.statusCode, 400);
  assert.match(r.json().error, /MP4/);
});

test('envia MP4, mostra a prévia e exige aprovação', async () => {
  const id = await makePost();
  const up = await upload(id, await version(id), MP4);
  assert.equal(up.statusCode, 200, up.body);
  assert.ok(up.json().post.video_path);
  const get = await call('GET', `/posts/${id}/video`);
  assert.equal(get.statusCode, 200);
  assert.equal(get.headers['content-type'], 'video/mp4');
  assert.deepEqual(get.rawPayload, MP4);
  const ap = await call('POST', `/posts/${id}/video/approve`, { version: await version(id) });
  assert.equal(ap.statusCode, 200);
  assert.ok(ap.json().post.video_approved_at);
});

test('versão antiga é recusada no envio', async () => {
  const id = await makePost();
  const r = await upload(id, (await version(id)) - 1, MP4);
  assert.equal(r.statusCode, 409);
});

test('aprovar sem vídeo é recusado', async () => {
  const id = await makePost();
  const r = await call('POST', `/posts/${id}/video/approve`, { version: await version(id) });
  assert.equal(r.statusCode, 409);
});
