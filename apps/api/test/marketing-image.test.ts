/** Imagem por IA no post do calendário. O gerador é simulado: nenhuma chamada real à OpenAI. */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile } from 'node:fs/promises';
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
import { buildImagePrompt, ImageError } from '../src/integrations/image.js';
import { setImageGeneratorForTests } from '../src/routes/marketing-image.js';

const DATABASE_URL = process.env.TEST_DATABASE_URL;
if (!DATABASE_URL) throw new Error('Defina TEST_DATABASE_URL para rodar os testes.');
const FAKE_PNG = Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex');

let db: Db;
let app: FastifyInstance;
let mediaDir: string;
const cookies: Record<string, string> = {};
const call = (method: string, url: string, payload?: unknown) =>
  app.inject({ method: method as 'GET', url: `/api/marketing${url}`, headers: { cookie: cookies.editor! }, payload: payload as object });
const version = async (id: string) => (await db.query<{ version: number }>('SELECT version FROM marketing_posts WHERE id = $1', [id])).rows[0]!.version;

async function makePost(approved: boolean) {
  const c = await db.query<{ id: string }>(
    `INSERT INTO content_items (type, status, title, body) VALUES ('social_post', $1, '[TESTE] post', '[TESTE] Texto do post.') RETURNING id`,
    [approved ? 'approved' : 'draft']);
  const p = await db.query<{ id: string }>(
    `INSERT INTO marketing_posts (channel, planned_date, topic, status, content_item_id) VALUES ('instagram', CURRENT_DATE, '[TESTE] tema', 'in_production', $1) RETURNING id`,
    [c.rows[0]!.id]);
  return p.rows[0]!.id;
}

before(async () => {
  mediaDir = await mkdtemp(path.join(tmpdir(), 'ivai-media-'));
  db = createDb(DATABASE_URL);
  await db.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public;');
  await runMigrations(db, () => {});
  const config = loadConfig({ NODE_ENV: 'test', DATABASE_URL, JWT_SECRET: 's'.repeat(40), STUDIO_MEDIA_DIR: mediaDir } as NodeJS.ProcessEnv);
  const providers = new Map<string, AIProvider>();
  app = await buildServer({ config, db, providers, orchestrator: new Orchestrator(db, providers) });
  const hash = await hashPassword('senha-teste-123');
  const { rows } = await db.query<{ id: string }>(`INSERT INTO users (name, email, password_hash, is_superadmin) VALUES ('admin', 'admin@t.local', $1, true) RETURNING id`, [hash]);
  void rows;
  const login = await app.inject({ method: 'POST', url: '/api/auth/login', payload: { email: 'admin@t.local', password: 'senha-teste-123' } });
  cookies.editor = `ivai_session=${login.cookies.find((c) => c.name === 'ivai_session')!.value}`;
});

after(async () => { setImageGeneratorForTests(null); await app?.close(); await db?.end(); });

test('prompt leva o tema e o texto aprovado, sem texto escrito na imagem', () => {
  const p = buildImagePrompt({ topic: 'Hérnia de disco', body: 'Linha\n\n  um   texto', instructions: '' });
  assert.match(p, /Tema: Hérnia de disco\./);
  assert.match(p, /Linha um texto/);
  assert.doesNotMatch(p, /Pedido adicional/);
  assert.match(p, /sem texto escrito na imagem/);
});

test('gera a imagem, guarda na pasta de mídia e sobe a versão', async () => {
  const id = await makePost(true);
  let receivedPrompt = '';
  setImageGeneratorForTests(async (prompt) => { receivedPrompt = prompt; return FAKE_PNG; });
  const before = await version(id);
  const r = await call('POST', `/posts/${id}/generate-image`, { version: before, instructions: 'cores suaves' });
  assert.equal(r.statusCode, 200, r.body);
  assert.match(receivedPrompt, /Pedido adicional: cores suaves/);
  const saved = await readFile(path.join(mediaDir, r.json().post.image_path));
  assert.deepEqual(saved, FAKE_PNG);
  assert.equal(r.json().post.version, before + 1);
  assert.equal(r.json().post.image_approved_at, null, 'imagem nova começa sem aprovação');
});

test('mostra a imagem para quem está logado', async () => {
  const id = (await db.query<{ id: string }>(`SELECT id FROM marketing_posts WHERE image_path IS NOT NULL LIMIT 1`)).rows[0]!.id;
  const r = await call('GET', `/posts/${id}/image`);
  assert.equal(r.statusCode, 200);
  assert.equal(r.headers['content-type'], 'image/png');
  assert.deepEqual(r.rawPayload, FAKE_PNG);
});

test('versão antiga é recusada; falha do gerador não grava nada', async () => {
  const id = await makePost(true);
  setImageGeneratorForTests(async () => { throw new ImageError('OPENAI_API_KEY não configurada no .env.'); });
  const v = await version(id);
  const stale = await call('POST', `/posts/${id}/generate-image`, { version: v - 1 });
  assert.equal(stale.statusCode, 409);
  const fail = await call('POST', `/posts/${id}/generate-image`, { version: v });
  assert.equal(fail.statusCode, 502);
  assert.match(fail.json().error, /OPENAI_API_KEY/);
  const row = (await db.query<{ image_path: string | null }>('SELECT image_path FROM marketing_posts WHERE id = $1', [id])).rows[0]!;
  assert.equal(row.image_path, null);
});

test('aprovação exige imagem e só registra depois de gerada', async () => {
  const id = await makePost(true);
  const v = await version(id);
  assert.equal((await call('POST', `/posts/${id}/image/approve`, { version: v })).statusCode, 409, 'sem imagem não aprova');
  setImageGeneratorForTests(async () => FAKE_PNG);
  const gen = await call('POST', `/posts/${id}/generate-image`, { version: v });
  const ok = await call('POST', `/posts/${id}/image/approve`, { version: gen.json().post.version });
  assert.equal(ok.statusCode, 200);
  assert.ok(ok.json().post.image_approved_at);
  const row = (await db.query<{ image_approved_by: string | null }>('SELECT image_approved_by FROM marketing_posts WHERE id = $1', [id])).rows[0]!;
  assert.ok(row.image_approved_by);
});
