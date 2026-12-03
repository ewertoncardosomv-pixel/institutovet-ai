import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import type { AppConfig } from '../src/config.js';
import type { Db } from '../src/lib/db.js';
import { createStudioMediaBackup, restoreStudioMediaBackup, verifyStudioMediaBackup } from '../src/studio/media-backup.js';

function config(media: string, backups: string): AppConfig {
  return { STUDIO_MEDIA_DIR: media, STUDIO_MEDIA_BACKUP_DIR: backups, STUDIO_MEDIA_BACKUP_KEEP: 2, STUDIO_MEDIA_BACKUP_INTERVAL_HOURS: 24 } as AppConfig;
}

test('verifica manifesto e hash dos arquivos de mídia', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'iv-media-verify-'));
  try {
    const backupRoot = path.join(root, 'backups'); const folder = path.join(backupRoot, 'studio-media-manual-test');
    await mkdir(folder, { recursive: true });
    const content = 'video bytes'; const fileHash = createHash('sha256').update(content).digest('hex');
    await writeFile(path.join(folder, 'lesson.mp4'), content);
    const manifest = JSON.stringify({ version: 1, files: [{ path: 'lesson.mp4', size: Buffer.byteLength(content), sha256: fileHash }] });
    await writeFile(path.join(folder, 'manifest.json'), manifest);
    const manifestHash = createHash('sha256').update(manifest).digest('hex');
    const result = await verifyStudioMediaBackup(config(path.join(root, 'media'), backupRoot), 'studio-media-manual-test', manifestHash);
    assert.deepEqual(result, { files: 1, bytes: Buffer.byteLength(content) });
    await writeFile(path.join(folder, 'lesson.mp4'), 'changed');
    await assert.rejects(() => verifyStudioMediaBackup(config(path.join(root, 'media'), backupRoot), 'studio-media-manual-test', manifestHash), /integridade/);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('rejeita caminhos de manifesto que tentam sair da pasta do backup', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'iv-media-traversal-'));
  try {
    const backupRoot = path.join(root, 'backups'); const folder = path.join(backupRoot, 'studio-media-manual-test');
    await mkdir(folder, { recursive: true });
    const manifest = JSON.stringify({ version: 1, files: [{ path: '../outside', size: 1, sha256: 'a'.repeat(64) }] });
    await writeFile(path.join(folder, 'manifest.json'), manifest);
    const hash = createHash('sha256').update(manifest).digest('hex');
    await assert.rejects(() => verifyStudioMediaBackup(config(path.join(root, 'media'), backupRoot), 'studio-media-manual-test', hash), /caminho ou metadado inválido/);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('cria backup de mídia e registra tipo manual', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'iv-media-create-'));
  try {
    const media = path.join(root, 'media'); const backups = path.join(root, 'backups');
    await mkdir(media); await writeFile(path.join(media, 'lesson.wav'), 'audio');
    const calls: { sql: string; values?: unknown[] }[] = [];
    const db = { query: async (sql: string, values?: unknown[]) => { calls.push({ sql, values }); return { rows: [{ id: 'backup-id', created_at: new Date().toISOString() }], rowCount: 1 }; } } as unknown as Db;
    const result = await createStudioMediaBackup(db, config(media, backups), { kind: 'manual', userId: 'user-id' }) as { folderName:string;fileCount:number;sizeBytes:number };
    assert.equal(result.fileCount, 1); assert.equal(result.sizeBytes, 5);
    assert.ok(calls.some(c => c.sql.includes('backup_type')));
    const savedManifest = await readFile(path.join(backups, result.folderName, 'manifest.json'), 'utf8');
    assert.match(savedManifest, /lesson.wav/);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('restaura mídia somente depois de validar backup e cria cópia de segurança prévia', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'iv-media-restore-'));
  try {
    const media = path.join(root, 'media'); const backups = path.join(root, 'backups');
    await mkdir(media); await writeFile(path.join(media, 'old.mp4'), 'old');
    const sourceFolder = path.join(backups, 'studio-media-manual-source'); await mkdir(sourceFolder, { recursive: true });
    const content = 'restored video'; await writeFile(path.join(sourceFolder, 'new.mp4'), content);
    const fileHash = createHash('sha256').update(content).digest('hex');
    const manifest = JSON.stringify({ version: 1, files: [{ path: 'new.mp4', size: Buffer.byteLength(content), sha256: fileHash }] }, null, 2);
    await writeFile(path.join(sourceFolder, 'manifest.json'), manifest);
    const manifestHash = createHash('sha256').update(manifest).digest('hex');
    let insertId = 0;
    const db = { query: async (sql: string, values?: unknown[]) => {
      if (sql.includes('SELECT folder_name,manifest_sha256,status')) return { rows: [{ folder_name: 'studio-media-manual-source', manifest_sha256: manifestHash, status: 'completed', file_count: 1, size_bytes: Buffer.byteLength(content) }], rowCount: 1 };
      if (sql.includes('INSERT INTO studio_media_backups')) return { rows: [{ id: `safety-${++insertId}`, created_at: new Date().toISOString() }], rowCount: 1 };
      return { rows: [], rowCount: 1 };
    } } as unknown as Db;
    const result = await restoreStudioMediaBackup(db, config(media, backups), { backupId: 'source-id', userId: 'user-id' });
    assert.equal(result.restoredFiles, 1); assert.equal(await readFile(path.join(media, 'new.mp4'), 'utf8'), content);
    assert.equal(result.safetyBackup.startsWith('studio-media-pre-restore-'), true);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('segundo backup reaproveita (link físico) os arquivos que não mudaram e continua verificável', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'iv-media-dedupe-'));
  try {
    const media = path.join(root, 'media'); const backups = path.join(root, 'backups');
    await mkdir(path.join(media, 'aula-1'), { recursive: true });
    await writeFile(path.join(media, 'aula-1', 'video.mp4'), 'v'.repeat(10_000));
    await writeFile(path.join(media, 'aula-1', 'cena.wav'), 'a1');
    const saved: { folder_name: string; manifest_sha256: string }[] = [];
    const db = { query: async (sql: string, values?: unknown[]) => {
      if (sql.includes('SELECT folder_name, manifest_sha256 FROM studio_media_backups')) return { rows: saved.slice(-1), rowCount: saved.length ? 1 : 0 };
      if (sql.includes('INSERT INTO studio_media_backups') && sql.includes("'completed'")) {
        saved.push({ folder_name: values![0] as string, manifest_sha256: values![3] as string });
        return { rows: [{ id: `b${saved.length}`, created_at: new Date().toISOString() }], rowCount: 1 };
      }
      return { rows: [], rowCount: 0 };
    } } as unknown as Db;
    const first = await createStudioMediaBackup(db, config(media, backups), { kind: 'manual' }) as { linkedFiles: number; folderName: string };
    assert.equal(first.linkedFiles, 0);
    await writeFile(path.join(media, 'aula-1', 'cena.wav'), 'a2-mudou');
    await new Promise((r) => setTimeout(r, 5)); // nome da pasta usa o horário
    const second = await createStudioMediaBackup(db, config(media, backups), { kind: 'auto' }) as { linkedFiles: number; folderName: string; fileCount: number };
    assert.equal(second.fileCount, 2);
    assert.equal(second.linkedFiles, 1, 'o vídeo igual não é copiado de novo');
    const { stat } = await import('node:fs/promises');
    const a = await stat(path.join(backups, first.folderName, 'aula-1', 'video.mp4'));
    const b = await stat(path.join(backups, second.folderName, 'aula-1', 'video.mp4'));
    assert.equal(a.ino, b.ino, 'mesmo conteúdo no disco');
    assert.equal(await readFile(path.join(backups, second.folderName, 'aula-1', 'cena.wav'), 'utf8'), 'a2-mudou');
    const v = await verifyStudioMediaBackup(config(media, backups), second.folderName, saved[1]!.manifest_sha256);
    assert.equal(v.files, 2);
  } finally { await rm(root, { recursive: true, force: true }); }
});
