import test from 'node:test';
import assert from 'node:assert/strict';
import { areSeparateDirectories, compareMigrations, nodeMajor } from '../src/lib/preflight.js';

test('identifica a versão principal do Node.js', () => {
  assert.equal(nodeMajor('v22.16.0'), 22);
  assert.equal(nodeMajor('24.0.1'), 24);
  assert.equal(nodeMajor('invalid'), 0);
});

test('detecta migrações ausentes e registros inesperados', () => {
  assert.deepEqual(compareMigrations(['001.sql', '002.sql'], ['001.sql', '003.sql']), {
    missing: ['002.sql'], unexpected: ['003.sql'],
  });
});

test('exige diretórios de mídia e backup separados', () => {
  assert.equal(areSeparateDirectories('/srv/media', '/srv/backups'), true);
  assert.equal(areSeparateDirectories('/srv/media', '/srv/media'), false);
  assert.equal(areSeparateDirectories('/srv/media', '/srv/media/backups'), false);
});
