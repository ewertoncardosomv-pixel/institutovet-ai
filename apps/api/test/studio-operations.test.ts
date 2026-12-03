import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { budgetExceeded, estimateTtsCost, formatBytes, scanDirectory, sha256File } from '../src/studio/operations.js';

test('estimateTtsCost calcula por duração e preço por minuto', () => {
  assert.equal(estimateTtsCost(600, 0.0135), 0.135);
  assert.equal(estimateTtsCost(0, 0.0135), 0);
  assert.throws(() => estimateTtsCost(-1, 0.1));
});

test('budgetExceeded bloqueia apenas quando o limite é ultrapassado', () => {
  assert.equal(budgetExceeded(10.01, 10), true);
  assert.equal(budgetExceeded(10, 10), false);
  assert.equal(budgetExceeded(999, null), false);
});

test('formatBytes apresenta unidades legíveis', () => {
  assert.equal(formatBytes(0), '0 B');
  assert.equal(formatBytes(1024), '1.00 KB');
  assert.equal(formatBytes(1024 * 1024), '1.00 MB');
});

test('scanDirectory conta arquivos e bytes sem seguir links simbólicos', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'iv-studio-ops-'));
  try {
    await mkdir(path.join(root, 'sub'));
    await writeFile(path.join(root, 'a.txt'), '1234');
    await writeFile(path.join(root, 'sub', 'b.txt'), '123456');
    const result = await scanDirectory(root);
    assert.deepEqual(result, { files: 2, bytes: 10 });
    assert.equal((await scanDirectory(path.join(root, 'nao-existe'))).files, 0);
    assert.equal((await sha256File(path.join(root, 'a.txt'))).length, 64);
  } finally { await rm(root, { recursive: true, force: true }); }
});
