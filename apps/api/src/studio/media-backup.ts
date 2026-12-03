import { createHash } from 'node:crypto';
import { copyFile, link, lstat, mkdir, readFile, readdir, rename, rm, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import type { AppConfig } from '../config.js';
import type { Db } from '../lib/db.js';
import { audit } from '../lib/audit.js';
import { sha256File } from './operations.js';

type BackupKind = 'manual' | 'auto' | 'pre-restore';
type ManifestEntry = { path: string; size: number; sha256: string };
let activeBackup: Promise<unknown> | null = null;

function timestamp(date = new Date()): string { return date.toISOString().replace(/[:.]/g, '-'); }
function safeRelative(value: string): boolean {
  if (!value || path.isAbsolute(value) || value.includes('\\')) return false;
  const segments = value.split('/');
  if (segments.some((segment) => !segment || segment === '.' || segment === '..' || /[<>:\"|?*\u0000-\u001f]/.test(segment) || /[. ]$/.test(segment))) return false;
  if (segments.some((segment) => /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(segment))) return false;
  return true;
}

export async function createStudioMediaBackup(db: Db, config: AppConfig, opts: { kind: BackupKind; userId?: string | null }): Promise<Record<string, unknown>> {
  if (activeBackup) throw new Error('Já existe um backup de mídia em andamento. Aguarde a conclusão.');
  const task = doCreateBackup(db, config, opts);
  activeBackup = task;
  try { return await task; } finally { activeBackup = null; }
}

async function doCreateBackup(db: Db, config: AppConfig, opts: { kind: BackupKind; userId?: string | null }): Promise<Record<string, unknown>> {
  const source = path.resolve(config.STUDIO_MEDIA_DIR);
  const targetRoot = path.resolve(config.STUDIO_MEDIA_BACKUP_DIR);
  if (targetRoot === source || targetRoot.startsWith(`${source}${path.sep}`) || source.startsWith(`${targetRoot}${path.sep}`)) {
    throw new Error('A pasta de backup precisa ser separada da pasta de mídia.');
  }
  const folderName = `studio-media-${opts.kind}-${timestamp()}`;
  const destination = path.join(targetRoot, folderName);
  const manifest: ManifestEntry[] = [];
  let totalBytes = 0;
  await mkdir(source, { recursive: true });
  await mkdir(targetRoot, { recursive: true });
  const sourceInfo = await lstat(source); const targetInfo = await lstat(targetRoot);
  if (!sourceInfo.isDirectory() || sourceInfo.isSymbolicLink()) throw new Error('A pasta de mídia precisa ser um diretório real, não um link simbólico.');
  if (!targetInfo.isDirectory() || targetInfo.isSymbolicLink()) throw new Error('A pasta de backup precisa ser um diretório real, não um link simbólico.');
  await mkdir(destination, { recursive: true });
  const previous = await previousBackup(db, targetRoot);
  let linkedFiles = 0;
  try {
    async function copyTree(from: string, to: string): Promise<void> {
      await mkdir(to, { recursive: true });
      for (const entry of await readdir(from, { withFileTypes: true })) {
        const src = path.join(from, entry.name); const dst = path.join(to, entry.name);
        if (entry.isSymbolicLink()) continue;
        if (entry.isDirectory()) await copyTree(src, dst);
        else if (entry.isFile()) {
          const rel = path.relative(source, src).split(path.sep).join('/');
          const info = await stat(src);
          const sha256 = await sha256File(src);
          // Arquivo igual ao da cópia anterior: liga ao mesmo conteúdo (link físico) em vez de duplicar.
          // Cada backup continua completo e verificável, mas vídeos que não mudaram não ocupam espaço de novo.
          const prev = previous?.files.get(rel);
          let linked = false;
          if (prev && prev.size === info.size && prev.sha256 === sha256) {
            linked = await link(path.join(previous!.folder, ...rel.split('/')), dst).then(() => true, () => false);
          }
          if (linked) linkedFiles += 1;
          else {
            await copyFile(src, dst);
            if (await sha256File(dst) !== sha256) throw new Error(`A cópia de ${rel} não confere com o original.`);
          }
          manifest.push({ path: rel, size: info.size, sha256 });
          totalBytes += info.size;
        }
      }
    }
    await copyTree(source, destination);
    const manifestText = JSON.stringify({ version: 1, createdAt: new Date().toISOString(), kind: opts.kind, files: manifest }, null, 2);
    await writeFile(path.join(destination, 'manifest.json'), manifestText, 'utf8');
    const manifestHash = createHash('sha256').update(manifestText).digest('hex');
    const saved = await db.query(
      `INSERT INTO studio_media_backups (folder_name,file_count,size_bytes,manifest_sha256,status,created_by,backup_type)
       VALUES ($1,$2,$3,$4,'completed',$5,$6) RETURNING id,created_at`,
      [folderName, manifest.length, totalBytes, manifestHash, opts.userId ?? null, opts.kind],
    );
    await audit(db, { userId: opts.userId ?? null, action: `studio.media_backup_${opts.kind}_completed`, entity: 'studio_media_backups', entityId: saved.rows[0]!.id, details: { folderName, fileCount: manifest.length, sizeBytes: totalBytes, manifestHash } });
    if (opts.kind === 'auto') await pruneStudioMediaBackups(db, config);
    return { id: saved.rows[0]!.id, folderName, fileCount: manifest.length, sizeBytes: totalBytes, linkedFiles, manifestHash, createdAt: saved.rows[0]!.created_at, backupType: opts.kind };
  } catch (error) {
    await rm(destination, { recursive: true, force: true }).catch(() => {});
    const message = error instanceof Error ? error.message.slice(0, 1000) : 'Falha desconhecida.';
    await db.query(
      `INSERT INTO studio_media_backups (folder_name,file_count,size_bytes,manifest_sha256,status,error,created_by,backup_type)
       VALUES ($1,$2,$3,'','failed',$4,$5,$6) ON CONFLICT (folder_name) DO NOTHING`,
      [folderName, manifest.length, totalBytes, message, opts.userId ?? null, opts.kind],
    ).catch(() => {});
    await audit(db, { userId: opts.userId ?? null, action: `studio.media_backup_${opts.kind}_failed`, entity: 'studio_media_backups', details: { folderName, error: message } }).catch(() => {});
    throw error;
  }
}

/** Última cópia concluída cujo manifesto ainda confere, para reaproveitar arquivos iguais. */
async function previousBackup(db: Db, targetRoot: string): Promise<{ folder: string; files: Map<string, ManifestEntry> } | null> {
  const { rows } = await db.query<{ folder_name: string; manifest_sha256: string }>(
    `SELECT folder_name, manifest_sha256 FROM studio_media_backups WHERE status='completed' ORDER BY created_at DESC LIMIT 1`);
  const row = rows[0];
  if (!row?.folder_name || !row.manifest_sha256 || path.basename(row.folder_name) !== row.folder_name) return null;
  const folder = path.join(targetRoot, row.folder_name);
  try {
    const text = await readFile(path.join(folder, 'manifest.json'), 'utf8');
    if (createHash('sha256').update(text).digest('hex') !== row.manifest_sha256) return null;
    const parsed = JSON.parse(text) as { files?: ManifestEntry[] };
    return { folder, files: new Map((parsed.files ?? []).filter((f) => safeRelative(f.path)).map((f) => [f.path, f])) };
  } catch { return null; }
}

export async function pruneStudioMediaBackups(db: Db, config: AppConfig): Promise<number> {
  const keep = config.STUDIO_MEDIA_BACKUP_KEEP;
  const { rows } = await db.query<{ id: string; folder_name: string }>(
    `SELECT id,folder_name FROM studio_media_backups WHERE backup_type='auto' AND status='completed' ORDER BY created_at DESC OFFSET $1`, [keep],
  );
  const root = path.resolve(config.STUDIO_MEDIA_BACKUP_DIR);
  for (const row of rows) {
    const folder = path.resolve(root, row.folder_name);
    if (path.dirname(folder) !== root || !row.folder_name.startsWith('studio-media-auto-')) continue;
    await rm(folder, { recursive: true, force: true });
    await db.query(`UPDATE studio_media_backups SET status='pruned' WHERE id=$1`, [row.id]);
  }
  return rows.length;
}

export async function verifyStudioMediaBackup(config: AppConfig, folderName: string, expectedManifestHash: string): Promise<{ files: number; bytes: number }> {
  if (path.basename(folderName) !== folderName || !folderName.startsWith('studio-media-')) throw new Error('Identificador de backup inválido.');
  const root = path.resolve(config.STUDIO_MEDIA_BACKUP_DIR);
  const folder = path.resolve(root, folderName);
  if (path.dirname(folder) !== root) throw new Error('Caminho de backup inválido.');
  const folderInfo = await lstat(folder);
  if (!folderInfo.isDirectory() || folderInfo.isSymbolicLink()) throw new Error('A pasta do backup não é um diretório seguro.');
  const manifestPath = path.join(folder, 'manifest.json');
  const manifestInfo = await lstat(manifestPath);
  if (!manifestInfo.isFile() || manifestInfo.isSymbolicLink()) throw new Error('O manifesto do backup não é um arquivo seguro.');
  const manifestText = await (await import('node:fs/promises')).readFile(manifestPath, 'utf8');
  const actualManifestHash = createHash('sha256').update(manifestText).digest('hex');
  if (actualManifestHash !== expectedManifestHash) throw new Error('O manifesto do backup foi alterado ou está corrompido.');
  const parsed = JSON.parse(manifestText) as { version?: number; files?: ManifestEntry[] };
  if (parsed.version !== 1 || !Array.isArray(parsed.files)) throw new Error('Formato de manifesto não reconhecido.');
  let bytes = 0;
  const seen = new Set<string>();
  for (const item of parsed.files) {
    if (seen.has(item.path)) throw new Error('Manifesto contém caminhos duplicados.');
    seen.add(item.path);
    if (!safeRelative(item.path) || !Number.isSafeInteger(item.size) || item.size < 0 || !/^[a-f0-9]{64}$/.test(item.sha256)) throw new Error('Manifesto contém um caminho ou metadado inválido.');
    const segments = item.path.split('/');
    let cursor = folder;
    for (const segment of segments) { cursor = path.join(cursor, segment); const part = await lstat(cursor); if (part.isSymbolicLink()) throw new Error('Manifesto aponta para link simbólico não permitido.'); }
    const file = path.resolve(folder, ...segments);
    if (!file.startsWith(`${folder}${path.sep}`)) throw new Error('Manifesto tenta acessar arquivo fora do backup.');
    const info = await stat(file);
    if (!info.isFile() || info.size !== item.size || await sha256File(file) !== item.sha256) throw new Error(`Falha na integridade do arquivo ${item.path}.`);
    bytes += info.size;
  }
  return { files: parsed.files.length, bytes };
}

export async function restoreStudioMediaBackup(db: Db, config: AppConfig, opts: { backupId: string; userId: string; ip?: string }): Promise<{ restoredFiles: number; restoredBytes: number; safetyBackup: string }> {
  const selected = await db.query<{ folder_name: string; manifest_sha256: string; status: string; file_count: number; size_bytes: string | number }>(
    `SELECT folder_name,manifest_sha256,status,file_count,size_bytes FROM studio_media_backups WHERE id=$1`, [opts.backupId],
  );
  const row = selected.rows[0];
  if (!row || row.status !== 'completed') throw new Error('Backup não encontrado ou não está concluído.');
  const verified = await verifyStudioMediaBackup(config, row.folder_name, row.manifest_sha256);
  if (verified.files !== Number(row.file_count) || verified.bytes !== Number(row.size_bytes)) throw new Error('A quantidade ou o tamanho dos arquivos não confere com o registro do backup.');
  const safety = await createStudioMediaBackup(db, config, { kind: 'pre-restore', userId: opts.userId });
  const backupFolder = path.resolve(config.STUDIO_MEDIA_BACKUP_DIR, row.folder_name);
  const manifest = JSON.parse(await (await import('node:fs/promises')).readFile(path.join(backupFolder, 'manifest.json'), 'utf8')) as { files: ManifestEntry[] };
  const mediaRoot = path.resolve(config.STUDIO_MEDIA_DIR);
  const parent = path.dirname(mediaRoot);
  const staging = path.join(parent, `${path.basename(mediaRoot)}-restore-${timestamp()}`);
  const previous = path.join(parent, `${path.basename(mediaRoot)}-previous-${timestamp()}`);
  await mkdir(staging, { recursive: true });
  try {
    for (const item of manifest.files) {
      const src = path.resolve(backupFolder, ...item.path.split('/'));
      const dst = path.resolve(staging, ...item.path.split('/'));
      if (!dst.startsWith(`${staging}${path.sep}`)) throw new Error('Caminho de restauração inválido.');
      await mkdir(path.dirname(dst), { recursive: true });
      await copyFile(src, dst);
    }
    // Verifica novamente o staging antes de substituir a pasta ativa.
    for (const item of manifest.files) {
      const file = path.resolve(staging, ...item.path.split('/'));
      const info = await stat(file);
      if (info.size !== item.size || await sha256File(file) !== item.sha256) throw new Error(`Falha ao validar a cópia restaurada: ${item.path}.`);
    }
    let movedCurrent = false;
    try {
      const currentExists = await stat(mediaRoot).then(() => true).catch(() => false);
      if (currentExists) { await rename(mediaRoot, previous); movedCurrent = true; }
      await rename(staging, mediaRoot);
    } catch (error) {
      if (movedCurrent) await rename(previous, mediaRoot).catch(() => {});
      throw error;
    }
    if (movedCurrent) await rm(previous, { recursive: true, force: true }).catch(() => {});
    await audit(db, { userId: opts.userId, action: 'studio.media_backup_restored', entity: 'studio_media_backups', entityId: opts.backupId, ip: opts.ip, details: { folderName: row.folder_name, restoredFiles: verified.files, restoredBytes: verified.bytes, safetyBackup: (safety as { folderName: string }).folderName } });
    return { restoredFiles: verified.files, restoredBytes: verified.bytes, safetyBackup: (safety as { folderName: string }).folderName };
  } catch (error) {
    await rm(staging, { recursive: true, force: true }).catch(() => {});
    throw error;
  }
}

export class StudioMediaBackupScheduler {
  private timer: NodeJS.Timeout | null = null;
  private first: NodeJS.Timeout | null = null;
  constructor(private db: Db, private config: AppConfig, private log: (message: string) => void = () => {}) {}
  start(firstCheckMs = 90_000, everyMs = 30 * 60_000): void {
    this.first = setTimeout(() => void this.check(), firstCheckMs);
    this.timer = setInterval(() => void this.check(), everyMs);
    this.first.unref?.(); this.timer.unref?.();
  }
  stop(): void { if (this.first) clearTimeout(this.first); if (this.timer) clearInterval(this.timer); }
  async check(): Promise<void> {
    try {
      const due = await this.db.query<{ last: Date | null }>(`SELECT max(created_at) AS last FROM studio_media_backups WHERE status='completed' AND backup_type IN ('auto','manual')`);
      const last = due.rows[0]?.last;
      if (last && Date.now() - new Date(last).getTime() < this.config.STUDIO_MEDIA_BACKUP_INTERVAL_HOURS * 3_600_000) return;
      const result = await createStudioMediaBackup(this.db, this.config, { kind: 'auto' });
      this.log(`[studio-media-backup] automático concluído: ${String(result.folderName)}`);
    } catch (error) { this.log(`[studio-media-backup] falha: ${(error as Error).message}`); }
  }
}
