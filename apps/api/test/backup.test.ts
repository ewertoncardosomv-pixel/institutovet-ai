/**
 * Testes de backup e restauração com PostgreSQL, pg_dump e pg_restore reais.
 */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, writeFile, rm } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { FastifyInstance } from 'fastify';
import { loadConfig, type AppConfig } from '../src/config.js';
import { createDb, type Db } from '../src/lib/db.js';
import { runMigrations } from '../src/lib/migrator.js';
import { buildServer } from '../src/server.js';
import { Orchestrator } from '../src/ai/orchestrator.js';
import { hashPassword } from '../src/lib/passwords.js';
import { BackupScheduler, createBackup, pruneBackups, restoreBackup, syncBackupRegistry, verifyBackupFile } from '../src/backup/backup.js';

const DATABASE_URL = process.env.TEST_DATABASE_URL;
if (!DATABASE_URL) throw new Error('Defina TEST_DATABASE_URL para rodar os testes.');

let db: Db;
let dir: string;
let copyDir: string;
let config: AppConfig;

const cfg = (extra: Record<string, string> = {}) => loadConfig({
  NODE_ENV: 'test', DATABASE_URL, JWT_SECRET: 'b'.repeat(40), BACKUP_DIR: dir, ...extra,
} as NodeJS.ProcessEnv);

const sha = async (f: string) => createHash('sha256').update(await readFile(f)).digest('hex');

before(async () => {
  dir = await mkdtemp(path.join(tmpdir(), 'ivai-bkp-'));
  copyDir = await mkdtemp(path.join(tmpdir(), 'ivai-bkp-copia-'));
  config = cfg();
  db = createDb(DATABASE_URL);
  await db.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public;');
  await runMigrations(db, () => {});
  await db.query(`INSERT INTO users (name, email, password_hash, is_superadmin) VALUES ('Original', 'original@t.local', 'x', true)`);
});

after(async () => {
  await db.end();
  await rm(dir, { recursive: true, force: true });
  await rm(copyDir, { recursive: true, force: true });
});

test('backup completo: arquivo gerado, verificado, com SHA-256 correto e registrado', async () => {
  const b = await createBackup(db, config, { kind: 'manual' });
  assert.equal(b.status, 'completed', b.error ?? '');
  const file = path.join(dir, b.file_name!);
  assert.ok(existsSync(file));
  assert.ok(Number(b.size_bytes) > 0);
  assert.equal(b.sha256, await sha(file));
  assert.ok(!existsSync(`${file}.parcial`), 'arquivo parcial deve ter sido renomeado');
  const log = await db.query(`SELECT 1 FROM audit_logs WHERE action = 'backup.completed' AND entity_id = $1`, [String(b.id)]);
  assert.equal(log.rowCount, 1);
});

test('dois pedidos ao mesmo tempo geram um backup só', async () => {
  const [a, b] = await Promise.all([createBackup(db, config, { kind: 'manual' }), createBackup(db, config, { kind: 'manual' })]);
  assert.equal(a.id, b.id);
});

test('cópia extra: segunda pasta recebe arquivo idêntico', async () => {
  const b = await createBackup(db, cfg({ BACKUP_COPY_DIR: copyDir }), { kind: 'manual' });
  assert.equal(b.status, 'completed');
  assert.equal(b.copy_error, null);
  assert.equal(await sha(b.copy_path!), b.sha256);
});

test('falha na cópia extra não invalida o backup, mas fica registrada', async () => {
  const blocker = path.join(dir, 'isto-e-um-arquivo');
  await writeFile(blocker, 'x');
  const b = await createBackup(db, cfg({ BACKUP_COPY_DIR: path.join(blocker, 'sub') }), { kind: 'manual' });
  assert.equal(b.status, 'completed');
  assert.equal(b.copy_path, null);
  assert.match(b.copy_error!, /Não foi possível copiar/);
});

test('banco inacessível: backup registrado como falha com motivo, sem arquivo parcial', async () => {
  const bad = cfg({ DATABASE_URL: DATABASE_URL.replace(/\/[^/]+$/, '/banco_que_nao_existe') });
  const b = await createBackup(db, bad, { kind: 'manual' });
  assert.equal(b.status, 'failed');
  assert.match(b.error!, /banco_que_nao_existe/);
  const leftovers = (await import('node:fs')).readdirSync(dir).filter((f) => f.endsWith('.parcial'));
  assert.deepEqual(leftovers, []);
});

test('retenção: mantém só os N automáticos mais recentes; manuais nunca são apagados', async () => {
  const keep2 = cfg({ BACKUP_KEEP: '2' });
  const autos = [];
  for (let i = 0; i < 3; i++) {
    autos.push(await createBackup(db, keep2, { kind: 'auto' }));
    await new Promise((r) => setTimeout(r, 1100)); // nomes de arquivo têm precisão de segundos
  }
  await pruneBackups(db, keep2);
  const { rows } = await db.query<{ id: string; status: string }>(`SELECT id, status FROM backups WHERE kind = 'auto' ORDER BY started_at`);
  assert.deepEqual(rows.map((r) => r.status), ['pruned', 'completed', 'completed']);
  assert.ok(!existsSync(path.join(dir, autos[0]!.file_name!)), 'arquivo do mais antigo foi apagado');
  const manual = await db.query(`SELECT 1 FROM backups WHERE kind = 'manual' AND status = 'pruned'`);
  assert.equal(manual.rowCount, 0);
});

test('agendador: faz backup quando está atrasado e não repete quando está em dia', async () => {
  const s = new BackupScheduler(db, cfg({ BACKUP_INTERVAL_HOURS: '24' }));
  assert.equal(await s.isDue(), false, 'acabou de haver backup');
  assert.equal(await s.check(), null);
  await db.query(`UPDATE backups SET finished_at = now() - interval '25 hours'`);
  assert.equal(await s.isDue(), true);
  const r = await s.check();
  assert.equal(r?.status, 'completed');
  assert.equal(r?.kind, 'auto');
});

test('ciclo completo: backup → alteração → restauração devolve exatamente o estado do backup', async () => {
  const snapshot = await createBackup(db, config, { kind: 'manual' });
  await db.query(`DELETE FROM users WHERE email = 'original@t.local'`);
  await db.query(`INSERT INTO users (name, email, password_hash) VALUES ('Novo', 'novo@t.local', 'x')`);

  await restoreBackup(config, path.join(dir, snapshot.file_name!));

  const emails = (await db.query<{ email: string }>('SELECT email FROM users ORDER BY email')).rows.map((r) => r.email);
  assert.deepEqual(emails, ['original@t.local']);

  // A foto restaurada traz o próprio backup como "em andamento"; a sincronização corrige a lista.
  const stale = await db.query(`SELECT 1 FROM backups WHERE status = 'running'`);
  assert.ok((stale.rowCount ?? 0) >= 1, 'cenário do defeito reproduzido');
  await syncBackupRegistry(db, config, { afterRestore: true });
  const running = await db.query(`SELECT 1 FROM backups WHERE status = 'running'`);
  assert.equal(running.rowCount, 0);
  const restored = await db.query(`SELECT status FROM backups WHERE file_name = $1`, [snapshot.file_name]);
  assert.deepEqual(restored.rows.map((r) => r.status), ['completed']);
  // Arquivos apagados pela retenção não aparecem como disponíveis
  const missing = await db.query<{ file_name: string }>(`SELECT file_name FROM backups WHERE status = 'completed'`);
  for (const r of missing.rows) assert.ok(existsSync(path.join(dir, r.file_name)), `${r.file_name} listado mas inexistente`);
});

test('ao ligar o sistema: backup interrompido vira falha com motivo claro', async () => {
  await db.query(`INSERT INTO backups (kind, status) VALUES ('auto', 'running')`);
  const r = await syncBackupRegistry(db, config);
  assert.equal(r.interrupted, 1);
  const row = await db.query(`SELECT error FROM backups WHERE status = 'failed' ORDER BY id DESC LIMIT 1`);
  assert.match(row.rows[0].error, /Interrompido/);
});

test('arquivo adulterado: verificação recusa antes de qualquer alteração', async () => {
  const b = await createBackup(db, config, { kind: 'manual' });
  const file = path.join(dir, b.file_name!);
  const bytes = await readFile(file);
  bytes[bytes.length - 10] = bytes[bytes.length - 10]! ^ 0xff;
  await writeFile(file, bytes);
  await assert.rejects(verifyBackupFile(config, file, b.sha256), /SHA-256 não confere/);
});

test('restauração de arquivo inválido falha e o banco continua intacto', async () => {
  const junk = path.join(dir, 'lixo.dump');
  await writeFile(junk, 'isto não é um backup');
  const before = (await db.query('SELECT count(*)::int AS n FROM users')).rows[0].n;
  await assert.rejects(restoreBackup(config, junk), /NÃO foi alterado/);
  const afterCount = (await db.query('SELECT count(*)::int AS n FROM users')).rows[0].n;
  assert.equal(afterCount, before);
});

test('painel: lista e backup manual exigem a permissão de backup', async () => {
  const app: FastifyInstance = await buildServer({ config, db, providers: new Map(), orchestrator: new Orchestrator(db, new Map()) });
  try {
    await db.query(`INSERT INTO users (name, email, password_hash, is_superadmin) VALUES ('Adm', 'adm@t.local', $1, true), ('Comum', 'comum@t.local', $1, false)`, [await hashPassword('senha-teste-123')]);
    const login = async (email: string) => {
      const r = await app.inject({ method: 'POST', url: '/api/auth/login', payload: { email, password: 'senha-teste-123' } });
      return `ivai_session=${r.cookies.find((c) => c.name === 'ivai_session')!.value}`;
    };
    const adm = await login('adm@t.local');
    const comum = await login('comum@t.local');

    assert.equal((await app.inject({ url: '/api/backups', headers: { cookie: comum } })).statusCode, 403);
    assert.equal((await app.inject({ method: 'POST', url: '/api/backups', headers: { cookie: comum } })).statusCode, 403);

    const made = await app.inject({ method: 'POST', url: '/api/backups', headers: { cookie: adm } });
    assert.equal(made.statusCode, 201, made.body);
    const list = (await app.inject({ url: '/api/backups', headers: { cookie: adm } })).json();
    assert.equal(list.items[0].status, 'completed');
    assert.equal(list.status.toolError, null);
    assert.equal(list.status.overdue, false);
  } finally {
    await app.close();
  }
});
