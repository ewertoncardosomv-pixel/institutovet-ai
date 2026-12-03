/**
 * Restaura o banco a partir de um backup. Uso: RESTAURAR-BACKUP.bat (com o sistema desligado).
 *
 * Travas de segurança:
 *  - recusa rodar com o sistema ligado;
 *  - exige digitar RESTAURAR para confirmar;
 *  - confere a integridade do arquivo (SHA-256 + leitura pelo pg_restore);
 *  - faz um backup de segurança do estado ATUAL antes de restaurar;
 *  - restaura numa transação única: se falhar no meio, o banco fica como estava.
 */
import readline from 'node:readline';
import path from 'node:path';
import { loadConfig } from '../config.js';
import { createDb } from '../lib/db.js';
import { runMigrations } from '../lib/migrator.js';
import { audit } from '../lib/audit.js';
import { backupDir, createBackup, restoreBackup, syncBackupRegistry, verifyBackupFile, type BackupRow } from '../backup/backup.js';

function ask(q: string): Promise<string> {
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  return new Promise((resolve) => rl.question(q, (a) => { rl.close(); resolve(a.trim()); }));
}

async function systemIsRunning(port: number): Promise<boolean> {
  try {
    const res = await fetch(`http://127.0.0.1:${port}/api/health`, { signal: AbortSignal.timeout(1500) });
    return res.ok;
  } catch {
    return false;
  }
}

const fmtSize = (n: number) => (n > 1024 * 1024 ? `${(n / 1024 / 1024).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1024))} KB`);
const fmtDate = (d: Date) => new Date(d).toLocaleString('pt-BR');
const KIND: Record<string, string> = { auto: 'automático', manual: 'manual', 'pre-restore': 'segurança (antes de restaurar)' };

const config = loadConfig();
let db = createDb(config.DATABASE_URL);
try {
  console.log('\nRESTAURAR BACKUP — INSTITUTOVET AI\n');
  if (await systemIsRunning(config.PORT)) {
    throw new Error('O sistema está ligado. Feche as janelas do sistema (ou rode PARAR.bat) e tente de novo.');
  }
  await runMigrations(db, () => {});

  const { rows } = await db.query<BackupRow>(
    `SELECT * FROM backups WHERE status = 'completed' ORDER BY started_at DESC LIMIT 30`,
  );
  if (rows.length === 0) throw new Error(`Nenhum backup registrado. Pasta de backups: ${backupDir(config)}`);

  console.log('Backups disponíveis (do mais recente para o mais antigo):\n');
  rows.forEach((b, i) => {
    console.log(`  ${String(i + 1).padStart(2)}) ${fmtDate(b.finished_at!)}  ·  ${KIND[b.kind] ?? b.kind}  ·  ${fmtSize(Number(b.size_bytes))}`);
  });
  const pick = rows[Number(await ask('\nNúmero do backup a restaurar (Enter para cancelar): ')) - 1];
  if (!pick) throw new Error('Cancelado. Nada foi alterado.');

  const file = path.join(backupDir(config), pick.file_name!);
  console.log(`\nConferindo o arquivo ${pick.file_name}...`);
  await verifyBackupFile(config, file, pick.sha256);
  console.log('  Arquivo íntegro.');

  console.log('\nATENÇÃO: todo o conteúdo atual do banco (usuários, histórico, auditoria) será SUBSTITUÍDO');
  console.log(`pelo conteúdo de ${fmtDate(pick.finished_at!)}. Antes disso, um backup de segurança do estado atual será feito.`);
  if ((await ask('\nPara confirmar, digite RESTAURAR: ')) !== 'RESTAURAR') throw new Error('Cancelado. Nada foi alterado.');

  console.log('\nFazendo backup de segurança do estado atual...');
  const safety = await createBackup(db, config, { kind: 'pre-restore' });
  if (safety.status !== 'completed') throw new Error(`O backup de segurança falhou, então a restauração foi cancelada: ${safety.error}`);
  console.log(`  Backup de segurança: ${safety.file_name}`);

  console.log('\nRestaurando (pode levar alguns minutos)...');
  await db.end(); // fecha as conexões para não segurar tabelas durante a troca
  await restoreBackup(config, file);

  db = createDb(config.DATABASE_URL);
  await runMigrations(db, () => {}); // se o backup for de uma versão anterior do sistema, atualiza a estrutura
  // O banco restaurado é uma foto de antes: alinha a lista de backups com os arquivos que existem na pasta
  // (inclui o backup de segurança recém-feito e qualquer backup posterior à foto).
  await syncBackupRegistry(db, config, { afterRestore: true });
  await audit(db, {
    userId: null, action: 'backup.restored', entity: 'backup',
    details: { restoredFile: pick.file_name, restoredFrom: pick.finished_at, safetyBackup: safety.file_name, via: 'cli' },
  });
  console.log('\nRestauração concluída. Ligue o sistema com INICIAR.bat.');
  console.log(`Se precisar desfazer, restaure o backup de segurança "${safety.file_name}".`);
} catch (err) {
  console.error(`\n${(err as Error).message}`);
  process.exitCode = 1;
} finally {
  await db.end().catch(() => {});
}
