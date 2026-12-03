/** Comercial vertical 15 s: roteiro, render 9:16 com FFmpeg e fluxo completo pela API (sem chamar IAs pagas). */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import type { FastifyInstance } from 'fastify';
import { loadConfig } from '../src/config.js';
import { createDb, type Db } from '../src/lib/db.js';
import { runMigrations } from '../src/lib/migrator.js';
import { buildServer } from '../src/server.js';
import { Orchestrator } from '../src/ai/orchestrator.js';
import { hashPassword } from '../src/lib/passwords.js';
import type { AIProvider } from '../src/ai/types.js';
import { parseCommercialScript, renderCommercialVideo } from '../src/studio/comercial.js';
import { pcm16ToWav } from '../src/studio/tts.js';
import { setCommercialDepsForTests } from '../src/routes/marketing-comercial.js';

const execFileP = promisify(execFile);
const DATABASE_URL = process.env.TEST_DATABASE_URL;
if (!DATABASE_URL) throw new Error('Defina TEST_DATABASE_URL para rodar os testes.');

const roteiro = (narracoes: string[]) => JSON.stringify({
  scenes: narracoes.map((n, i) => ({ narracao: n, visual: `Cena ${i + 1}: consultório veterinário limpo e acolhedor, luz natural` })),
});

test('aceita roteiro de 2 a 4 cenas dentro do limite de palavras', () => {
  const scenes = parseCommercialScript(`Segue o roteiro: ${roteiro(['Seu cão sente dor?', 'Agende sua avaliação hoje.'])}`);
  assert.equal(scenes.length, 2);
});

test('recusa roteiro com palavras demais para 15 segundos', () => {
  const longo = Array(4).fill('palavra '.repeat(11).trim()); // 44 palavras
  assert.throws(() => parseCommercialScript(roteiro(longo)), /palavras/);
});

test('recusa resposta que não é JSON ou tem cenas demais', () => {
  assert.throws(() => parseCommercialScript('sem json aqui'), /JSON/);
  assert.throws(() => parseCommercialScript(roteiro(['um', 'dois', 'tres', 'quatro', 'cinco'])), /formato|palavras/);
});

test('renderiza 1080×1920 com a duração da narração', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'ivai-comercial-'));
  const png = path.join(dir, 'imagem.png');
  await execFileP('ffmpeg', ['-y', '-hide_banner', '-loglevel', 'error', '-f', 'lavfi', '-i', 'color=c=0x2a7f62:s=1024x1536', '-frames:v', '1', png]);
  const wav1 = path.join(dir, 'a.wav'); const wav2 = path.join(dir, 'b.wav');
  await writeFile(wav1, pcm16ToWav(Buffer.alloc(24_000 * 2 * 2))); // 2 s
  await writeFile(wav2, pcm16ToWav(Buffer.alloc(24_000 * 2 * 3))); // 3 s
  const out = path.join(dir, 'comercial.mp4');
  const res = await renderCommercialVideo({
    scenes: [
      { imagePath: png, audioPath: wav1, audioDurationMs: 2000 },
      { imagePath: png, audioPath: wav2, audioDurationMs: 3000 },
    ],
    outputPath: out, workDir: path.join(dir, 'work'),
  });
  assert.equal(res.durationMs, 5000);
  const { stdout } = await execFileP('ffprobe', ['-v', 'error', '-select_streams', 'v:0', '-show_entries', 'stream=width,height:format=duration', '-of', 'json', out]);
  const info = JSON.parse(stdout) as { streams: { width: number; height: number }[]; format: { duration: string } };
  assert.equal(info.streams[0]!.width, 1080);
  assert.equal(info.streams[0]!.height, 1920);
  assert.ok(Math.abs(Number(info.format.duration) - 5) < 0.3, `duração ${info.format.duration}`);
});

test('recusa render acima de 15 segundos antes de chamar o FFmpeg', async () => {
  await assert.rejects(renderCommercialVideo({
    scenes: [{ imagePath: '/nao-existe.png', audioPath: '/nao-existe.wav', audioDurationMs: 16_000 }],
    outputPath: '/nao-existe.mp4', workDir: tmpdir(),
  }), /máximo é 15/);
});

// ---- fluxo completo pela API ----
let db: Db;
let app: FastifyInstance;
let cookie: string;
let mediaDir: string;
let pngBytes: Buffer;

const call = (method: string, url: string, payload?: unknown) =>
  app.inject({ method: method as 'GET', url: `/api/marketing${url}`, headers: { cookie }, payload: payload as object });

async function makePost() {
  const c = await db.query<{ id: string }>(
    `INSERT INTO content_items (type, status, title, body) VALUES ('social_post', 'approved', '[TESTE] post', '[TESTE] Cães com dor nas costas precisam de avaliação.') RETURNING id`);
  const p = await db.query<{ id: string }>(
    `INSERT INTO marketing_posts (channel, planned_date, topic, status, content_item_id) VALUES ('instagram', CURRENT_DATE, '[TESTE] comercial', 'in_production', $1) RETURNING id`,
    [c.rows[0]!.id]);
  return p.rows[0]!.id;
}
const postRow = async (id: string) => (await db.query<{ version: number; video_path: string | null; video_approved_at: string | null }>(
  'SELECT version, video_path, video_approved_at FROM marketing_posts WHERE id = $1', [id])).rows[0]!;

async function waitFinal(id: string, timeoutMs = 60_000) {
  const end = Date.now() + timeoutMs;
  for (;;) {
    const r = await call('GET', `/posts/${id}/comercial/status`);
    const s = r.json() as { state: string; message: string | null };
    if (s.state === 'ready' || s.state === 'error') return s;
    if (Date.now() > end) throw new Error(`Tempo esgotado; estado atual ${s.state}`);
    await new Promise((r) => setTimeout(r, 300));
  }
}

before(async () => {
  mediaDir = await mkdtemp(path.join(tmpdir(), 'ivai-comercial-media-'));
  db = createDb(DATABASE_URL);
  await db.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public;');
  await runMigrations(db, () => {});
  const config = loadConfig({ NODE_ENV: 'test', DATABASE_URL, JWT_SECRET: 's'.repeat(40), STUDIO_MEDIA_DIR: mediaDir } as NodeJS.ProcessEnv);
  const providers = new Map<string, AIProvider>();
  providers.set('anthropic', {
    id: 'anthropic', label: 'Claude', vendor: 'Anthropic', defaultModel: 'x',
    isConfigured: () => true,
    generate: async () => ({ text: roteiro(['Seu cão sente dor nas costas?', 'Agende a avaliação do seu pet.']), model: 'x', inputTokens: 1, outputTokens: 1 }),
    listModels: async () => [],
  } as unknown as AIProvider);
  app = await buildServer({ config, db, providers, orchestrator: new Orchestrator(db, providers) });
  const hash = await hashPassword('senha-teste-123');
  await db.query(`INSERT INTO users (name, email, password_hash, is_superadmin) VALUES ('admin', 'admin@t.local', $1, true)`, [hash]);
  const login = await app.inject({ method: 'POST', url: '/api/auth/login', payload: { email: 'admin@t.local', password: 'senha-teste-123' } });
  cookie = `ivai_session=${login.cookies.find((c) => c.name === 'ivai_session')!.value}`;

  const pngDir = await mkdtemp(path.join(tmpdir(), 'ivai-comercial-png-'));
  pngBytes = Buffer.alloc(0);
  const pngPath = path.join(pngDir, 'p.png');
  await execFileP('ffmpeg', ['-y', '-hide_banner', '-loglevel', 'error', '-f', 'lavfi', '-i', 'color=c=0x2a7f62:s=1024x1536', '-frames:v', '1', pngPath]);
  pngBytes = await readFile(pngPath);
});

after(async () => { setCommercialDepsForTests(null); await app?.close(); await db?.end(); });

test('gera o comercial em segundo plano e grava no post aguardando aprovação', async () => {
  setCommercialDepsForTests({
    image: async () => pngBytes,
    speech: async () => pcm16ToWav(Buffer.alloc(24_000 * 2 * 2)), // 2 s por cena
  });
  const id = await makePost();
  const before = await postRow(id);
  const start = await call('POST', `/posts/${id}/comercial`, { version: before.version, instructions: '' });
  assert.equal(start.statusCode, 202, start.body);
  const s = await waitFinal(id);
  assert.equal(s.state, 'ready', s.message ?? '');
  const after = await postRow(id);
  assert.ok(after.video_path?.endsWith('.mp4'));
  assert.equal(after.version, before.version + 1);
  assert.equal(after.video_approved_at, null);
  const get = await call('GET', `/posts/${id}/video`);
  assert.equal(get.statusCode, 200);
  assert.equal(get.rawPayload.subarray(4, 8).toString('ascii'), 'ftyp');
});

test('falha de IA aparece no status e não altera o post', async () => {
  setCommercialDepsForTests({
    image: async () => { throw new Error('OpenAI indisponível (teste)'); },
    speech: async () => pcm16ToWav(Buffer.alloc(24_000 * 2)),
  });
  const id = await makePost();
  const before = await postRow(id);
  const start = await call('POST', `/posts/${id}/comercial`, { version: before.version, instructions: '' });
  assert.equal(start.statusCode, 202);
  const s = await waitFinal(id);
  assert.equal(s.state, 'error');
  assert.match(s.message ?? '', /indisponível/);
  const after = await postRow(id);
  assert.equal(after.version, before.version);
  assert.equal(after.video_path, null);
});

test('recusa versão antiga', async () => {
  const id = await makePost();
  const before = await postRow(id);
  const r = await call('POST', `/posts/${id}/comercial`, { version: before.version - 1, instructions: '' });
  assert.equal(r.statusCode, 409);
});
