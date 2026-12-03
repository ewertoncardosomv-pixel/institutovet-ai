/**
 * Backup do banco de dados com as ferramentas oficiais do PostgreSQL (pg_dump / pg_restore).
 *
 * Cada backup:
 *  1. é gerado com pg_dump no formato "custom" (compactado, restaurável com pg_restore);
 *  2. é VERIFICADO lendo o índice do arquivo com pg_restore --list (arquivo corrompido = falha);
 *  3. recebe um código SHA-256 para conferência de integridade;
 *  4. opcionalmente é copiado para uma segunda pasta (ex.: Google Drive);
 *  5. é registrado na tabela `backups` e na auditoria.
 * Backups automáticos antigos são apagados mantendo os BACKUP_KEEP mais recentes.
 */
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createReadStream, existsSync, readdirSync } from 'node:fs';
import { copyFile, mkdir, readdir, rename, rm, stat } from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';
import type { AppConfig } from '../config.js';
import type { Db } from '../lib/db.js';
import { audit } from '../lib/audit.js';

const run = promisify(execFile);

export type BackupKind = 'auto' | 'manual' | 'pre-restore';

export interface BackupRow {
  id: string;
  kind: BackupKind;
  status: 'running' | 'completed' | 'failed' | 'pruned';
  file_name: string | null;
  size_bytes: string | null;
  sha256: string | null;
  copy_path: string | null;
  copy_error: string | null;
  error: string | null;
  started_at: Date;
  finished_at: Date | null;
}

// ---------- caminhos e ferramentas ----------

export function backupDir(config: AppConfig): string {
  return path.resolve(process.cwd(), config.BACKUP_DIR);
}

/** Localiza pg_dump/pg_restore: PG_BIN_DIR → PATH → instalação padrão do PostgreSQL no Windows. */
export function findPgTool(tool: 'pg_dump' | 'pg_restore', config: AppConfig): string {
  const exe = process.platform === 'win32' ? `${tool}.exe` : tool;
  const candidates: string[] = [];
  if (config.PG_BIN_DIR) candidates.push(path.join(config.PG_BIN_DIR, exe));
  for (const dir of (process.env.PATH ?? '').split(path.delimiter)) if (dir) candidates.push(path.join(dir, exe));
  if (process.platform === 'win32') {
    const base = 'C:\\Program Files\\PostgreSQL';
    try {
      // Versões mais novas primeiro (o pg_dump precisa ser da mesma versão do servidor ou mais nova).
      const versions = readdirSync(base).sort((a, b) => Number(b.replace(/\D/g, '')) - Number(a.replace(/\D/g, '')));
      for (const v of versions) candidates.push(path.join(base, v, 'bin', exe));
    } catch { /* PostgreSQL não está no local padrão */ }
  } else {
    for (const v of ['18', '17', '16', '15']) candidates.push(`/usr/lib/postgresql/${v}/bin/${tool}`);
  }
  const found = candidates.find((c) => existsSync(c));
  if (!found) {
    throw new Error(`Não encontrei o ${tool}. Ele vem junto com o PostgreSQL; se estiver em outra pasta, informe PG_BIN_DIR no .env.`);
  }
  return found;
}

interface DbConn { host: string; port: string; user: string; password: string; database: string }

export function parseDatabaseUrl(url: string): DbConn {
  const u = new URL(url);
  return {
    host: u.hostname || 'localhost',
    port: u.port || '5432',
    user: decodeURIComponent(u.username),
    password: decodeURIComponent(u.password),
    database: decodeURIComponent(u.pathname.replace(/^\//, '')),
  };
}

function pgArgs(c: DbConn): string[] {
  return ['-h', c.host, '-p', c.port, '-U', c.user];
}

function pgEnv(c: DbConn): NodeJS.ProcessEnv {
  // A senha vai por variável de ambiente, nunca na linha de comando (que fica visível para outros processos).
  return { ...process.env, PGPASSWORD: c.password };
}

async function sha256(file: string): Promise<string> {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(file)) hash.update(chunk as Buffer);
  return hash.digest('hex');
}

function stamp(d = new Date()): string {
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}_${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
}

function cleanError(err: unknown): string {
  const e = err as { stderr?: string; message?: string };
  const text = (e.stderr?.trim() || e.message || String(err)).split('\n').slice(0, 4).join(' ');
  return text.replace(/password=\S+/gi, 'password=***').slice(0, 600);
}

// ---------- backup ----------

let inFlight: Promise<BackupRow> | null = null;

/** Faz um backup. Se já houver um em andamento, devolve o mesmo (não roda dois ao mesmo tempo). */
export function createBackup(db: Db, config: AppConfig, opts: { kind: BackupKind; userId?: string | null }): Promise<BackupRow> {
  if (!inFlight) {
    inFlight = doBackup(db, config, opts).finally(() => { inFlight = null; });
  }
  return inFlight;
}

async function doBackup(db: Db, config: AppConfig, opts: { kind: BackupKind; userId?: string | null }): Promise<BackupRow> {
  const { rows } = await db.query<{ id: string }>(
    `INSERT INTO backups (kind, status, created_by) VALUES ($1, 'running', $2) RETURNING id`,
    [opts.kind, opts.userId ?? null],
  );
  const id = rows[0]!.id;
  const conn = parseDatabaseUrl(config.DATABASE_URL);
  const dir = backupDir(config);
  const fileName = `institutovet_ai_${stamp()}_${opts.kind}.dump`;
  const finalPath = path.join(dir, fileName);
  const partial = `${finalPath}.parcial`;

  try {
    await mkdir(dir, { recursive: true });
    const pgDump = findPgTool('pg_dump', config);
    const pgRestore = findPgTool('pg_restore', config);

    await run(pgDump, [...pgArgs(conn), '-d', conn.database, '-Fc', '--no-owner', '-f', partial], {
      env: pgEnv(conn), timeout: 15 * 60_000, windowsHide: true,
    });
    // Verificação: o arquivo precisa ser legível pelo pg_restore e conter as tabelas do sistema.
    const { stdout } = await run(pgRestore, ['--list', partial], { env: pgEnv(conn), timeout: 5 * 60_000, windowsHide: true, maxBuffer: 64 * 1024 * 1024 });
    for (const table of ['users', 'audit_logs', 'ai_requests']) {
      if (!new RegExp(`TABLE (DATA )?public ${table}\\b`).test(stdout)) {
        throw new Error(`Verificação falhou: a tabela ${table} não está no arquivo de backup.`);
      }
    }
    await rename(partial, finalPath);
    const size = (await stat(finalPath)).size;
    const hash = await sha256(finalPath);

    // Cópia extra (opcional). Falha na cópia não invalida o backup principal, mas fica registrada.
    let copyPath: string | null = null;
    let copyError: string | null = null;
    if (config.BACKUP_COPY_DIR) {
      try {
        await mkdir(config.BACKUP_COPY_DIR, { recursive: true });
        copyPath = path.join(config.BACKUP_COPY_DIR, fileName);
        await copyFile(finalPath, copyPath);
        if ((await sha256(copyPath)) !== hash) throw new Error('a cópia ficou diferente do original');
      } catch (err) {
        copyError = `Não foi possível copiar para ${config.BACKUP_COPY_DIR}: ${cleanError(err)}`;
        copyPath = null;
      }
    }

    const done = await db.query<BackupRow>(
      `UPDATE backups SET status = 'completed', file_name = $2, size_bytes = $3, sha256 = $4, copy_path = $5, copy_error = $6, finished_at = now()
        WHERE id = $1 RETURNING *`,
      [id, fileName, size, hash, copyPath, copyError],
    );
    await audit(db, {
      userId: opts.userId ?? null, action: 'backup.completed', entity: 'backup', entityId: String(id),
      details: { kind: opts.kind, file: fileName, sizeBytes: size, copied: !!copyPath, copyError },
    });
    await pruneBackups(db, config);
    return done.rows[0]!;
  } catch (err) {
    await rm(partial, { force: true }).catch(() => {});
    const message = cleanError(err);
    const failed = await db.query<BackupRow>(
      `UPDATE backups SET status = 'failed', error = $2, finished_at = now() WHERE id = $1 RETURNING *`, [id, message],
    );
    await audit(db, { userId: opts.userId ?? null, action: 'backup.failed', entity: 'backup', entityId: String(id), details: { kind: opts.kind, error: message } });
    return failed.rows[0]!;
  }
}

/** Apaga os backups AUTOMÁTICOS mais antigos, mantendo os BACKUP_KEEP mais recentes. Manuais nunca são apagados. */
export async function pruneBackups(db: Db, config: AppConfig): Promise<number> {
  const { rows } = await db.query<{ id: string; file_name: string; copy_path: string | null }>(
    `SELECT id, file_name, copy_path FROM backups WHERE kind = 'auto' AND status = 'completed'
      ORDER BY started_at DESC OFFSET $1`, [config.BACKUP_KEEP],
  );
  for (const r of rows) {
    await rm(path.join(backupDir(config), r.file_name), { force: true });
    if (r.copy_path) await rm(r.copy_path, { force: true }).catch(() => {});
    await db.query(`UPDATE backups SET status = 'pruned' WHERE id = $1`, [r.id]);
  }
  return rows.length;
}

// ---------- restauração (usada somente pelo atalho RESTAURAR-BACKUP, com o sistema desligado) ----------

export async function verifyBackupFile(config: AppConfig, file: string, expectedSha?: string | null): Promise<void> {
  if (!existsSync(file)) throw new Error(`Arquivo não encontrado: ${file}`);
  if (expectedSha) {
    const actual = await sha256(file);
    if (actual !== expectedSha) throw new Error('O arquivo de backup foi alterado ou está corrompido (código SHA-256 não confere).');
  }
  const conn = parseDatabaseUrl(config.DATABASE_URL);
  await run(findPgTool('pg_restore', config), ['--list', file], { env: pgEnv(conn), windowsHide: true, maxBuffer: 64 * 1024 * 1024 });
}

/**
 * Substitui o conteúdo do banco pelo do backup, numa transação única:
 * se qualquer passo falhar, o banco continua exatamente como estava.
 */
export async function restoreBackup(config: AppConfig, file: string): Promise<void> {
  const conn = parseDatabaseUrl(config.DATABASE_URL);
  try {
    await run(findPgTool('pg_restore', config), [
      ...pgArgs(conn), '-d', conn.database, '--clean', '--if-exists', '--no-owner', '--single-transaction', '--exit-on-error', file,
    ], { env: pgEnv(conn), timeout: 30 * 60_000, windowsHide: true, maxBuffer: 64 * 1024 * 1024 });
  } catch (err) {
    throw new Error(`A restauração falhou e o banco NÃO foi alterado: ${cleanError(err)}`);
  }
}

/**
 * Alinha a tabela `backups` com os arquivos que existem de verdade na pasta.
 * Necessário depois de uma restauração: o banco restaurado é uma "foto" de antes, então
 * (a) o registro do próprio backup aparece como "em andamento" (a foto foi tirada durante ele) e
 * (b) backups feitos depois daquela foto somem da lista, embora os arquivos continuem na pasta.
 * Também é chamado ao ligar o sistema, para limpar backups interrompidos por desligamento.
 */
export async function syncBackupRegistry(
  db: Db, config: AppConfig, opts: { afterRestore?: boolean } = {},
): Promise<{ registered: number; interrupted: number }> {
  let interrupted = 0;
  if (opts.afterRestore) {
    // Registros "em andamento" que vieram dentro da foto restaurada não correspondem a nada real:
    // o backup a que se referem terminou (e o arquivo será registrado logo abaixo, se existir).
    await db.query(`DELETE FROM backups WHERE status = 'running'`);
  } else {
    // Ao ligar o sistema: nenhum backup pode estar rodando; os que ficaram assim foram interrompidos.
    const r = await db.query(
      `UPDATE backups SET status = 'failed', error = 'Interrompido: o sistema foi desligado durante o backup.', finished_at = now()
        WHERE status = 'running'`,
    );
    interrupted = r.rowCount ?? 0;
  }

  const known = new Set((await db.query<{ file_name: string }>(`SELECT file_name FROM backups WHERE file_name IS NOT NULL`)).rows.map((r) => r.file_name));
  let registered = 0;
  for (const name of await listBackupFiles(config)) {
    if (known.has(name)) continue;
    const kind = (/_(auto|manual|pre-restore)\.dump$/.exec(name)?.[1] ?? 'manual') as BackupKind;
    const file = path.join(backupDir(config), name);
    const info = await stat(file);
    await db.query(
      `INSERT INTO backups (kind, status, file_name, size_bytes, sha256, started_at, finished_at)
       VALUES ($1, 'completed', $2, $3, $4, $5, $5)`,
      [kind, name, info.size, await sha256(file), info.mtime],
    );
    registered++;
  }
  // Registros "concluídos" cujo arquivo já não existe (ex.: apagado pela retenção depois da foto restaurada).
  const completed = await db.query<{ id: string; file_name: string }>(`SELECT id, file_name FROM backups WHERE status = 'completed'`);
  for (const r of completed.rows) {
    if (!existsSync(path.join(backupDir(config), r.file_name))) {
      await db.query(`UPDATE backups SET status = 'pruned' WHERE id = $1`, [r.id]);
    }
  }
  return { registered, interrupted };
}

/** Arquivos .dump presentes na pasta (inclusive os que não estão registrados no banco). */
export async function listBackupFiles(config: AppConfig): Promise<string[]> {
  const dir = backupDir(config);
  if (!existsSync(dir)) return [];
  return (await readdir(dir)).filter((f) => f.endsWith('.dump')).sort().reverse();
}

// ---------- agendamento ----------

/**
 * Agendador tolerante a computador desligado: em vez de "todo dia às 3h", ele verifica a cada
 * 30 minutos se o último backup bem-sucedido tem mais de BACKUP_INTERVAL_HOURS — e, se tiver, faz um.
 * Assim, se o PC estava desligado no horário, o backup acontece assim que o sistema ligar.
 */
export class BackupScheduler {
  private timer: NodeJS.Timeout | null = null;
  private first: NodeJS.Timeout | null = null;

  constructor(private db: Db, private config: AppConfig, private log: (m: string) => void = () => {}) {}

  start(firstCheckMs = 60_000, everyMs = 30 * 60_000): void {
    this.first = setTimeout(() => void this.check(), firstCheckMs);
    this.timer = setInterval(() => void this.check(), everyMs);
    this.first.unref?.();
    this.timer.unref?.();
  }

  stop(): void {
    if (this.first) clearTimeout(this.first);
    if (this.timer) clearInterval(this.timer);
  }

  async isDue(): Promise<boolean> {
    const { rows } = await this.db.query<{ last: Date | null }>(
      `SELECT max(finished_at) AS last FROM backups WHERE status IN ('completed', 'pruned')`,
    );
    const last = rows[0]?.last;
    return !last || Date.now() - new Date(last).getTime() >= this.config.BACKUP_INTERVAL_HOURS * 3600_000;
  }

  async check(): Promise<BackupRow | null> {
    try {
      if (!(await this.isDue())) return null;
      const r = await createBackup(this.db, this.config, { kind: 'auto' });
      this.log(r.status === 'completed' ? `[backup] automático concluído: ${r.file_name}` : `[backup] automático FALHOU: ${r.error}`);
      return r;
    } catch (err) {
      this.log(`[backup] erro no agendador: ${(err as Error).message}`);
      return null;
    }
  }
}
