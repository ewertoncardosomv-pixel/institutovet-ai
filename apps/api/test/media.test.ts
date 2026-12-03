import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import Fastify from 'fastify';
import { parseRange, resolveMediaPath, sendMediaFile } from '../src/lib/media.js';

test('Range: intervalos válidos, sufixo e pedidos impossíveis', () => {
  assert.equal(parseRange(undefined, 100), null);
  assert.deepEqual(parseRange('bytes=0-9', 100), { start: 0, end: 9 });
  assert.deepEqual(parseRange('bytes=90-', 100), { start: 90, end: 99 });
  assert.deepEqual(parseRange('bytes=-10', 100), { start: 90, end: 99 });
  assert.deepEqual(parseRange('bytes=50-500', 100), { start: 50, end: 99 });
  assert.equal(parseRange('bytes=100-', 100), 'invalid');
  assert.equal(parseRange('bytes=5-1', 100), 'invalid');
  assert.equal(parseRange('items=0-1', 100), 'invalid');
});

test('caminho de mídia não sai da pasta permitida', () => {
  assert.ok(resolveMediaPath('/m', 'aula/video.mp4'));
  assert.equal(resolveMediaPath('/m', '../etc/passwd'), null);
  assert.equal(resolveMediaPath('/m', '/etc/passwd'), null);
});

test('vídeo é servido em fluxo, com 206 para o trecho pedido (o navegador consegue avançar)', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'iv-media-range-'));
  const app = Fastify();
  try {
    await mkdir(path.join(root, 'aula'));
    await writeFile(path.join(root, 'aula', 'v.mp4'), Buffer.from('0123456789'));
    app.get('/f', (req, reply) => sendMediaFile(req, reply, root, 'aula/v.mp4', 'video/mp4', 'sem arquivo'));
    app.get('/x', (req, reply) => sendMediaFile(req, reply, root, 'aula/nao-existe.mp4', 'video/mp4', 'sem arquivo'));
    const full = await app.inject({ url: '/f' });
    assert.equal(full.statusCode, 200); assert.equal(full.body, '0123456789'); assert.equal(full.headers['accept-ranges'], 'bytes');
    const part = await app.inject({ url: '/f', headers: { range: 'bytes=2-5' } });
    assert.equal(part.statusCode, 206); assert.equal(part.body, '2345'); assert.equal(part.headers['content-range'], 'bytes 2-5/10');
    assert.equal((await app.inject({ url: '/f', headers: { range: 'bytes=20-' } })).statusCode, 416);
    assert.equal((await app.inject({ url: '/x' })).statusCode, 404);
  } finally { await app.close(); await rm(root, { recursive: true, force: true }); }
});
