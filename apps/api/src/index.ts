import { loadConfig } from './config.js';
import { createDb } from './lib/db.js';
import { runMigrations } from './lib/migrator.js';
import { createProviderRegistry } from './ai/registry.js';
import { Orchestrator } from './ai/orchestrator.js';
import { PipelineRunner } from './ai/pipeline.js';
import { ResearchRunner } from './ai/research.js';
import { buildServer } from './server.js';
import { BackupScheduler, syncBackupRegistry } from './backup/backup.js';
import { StudioMediaBackupScheduler } from './studio/media-backup.js';

async function main() {
  const config = loadConfig();
  const db = createDb(config.DATABASE_URL);
  await runMigrations(db);
  const providers = createProviderRegistry(config);

  // Colaborações que estavam rodando quando o sistema foi desligado não continuam sozinhas:
  // ficam marcadas como interrompidas (as etapas já concluídas continuam no histórico).
  const interrupted = await db.query(
    `UPDATE ai_requests SET status = 'failed', error = 'Interrompida: o sistema foi desligado durante a execução.', finished_at = now()
      WHERE status = 'running' RETURNING id`,
  );

  const orchestrator = new Orchestrator(db, providers, (m) => console.warn(m));
  const pipelines = new PipelineRunner(db, providers, (m) => console.warn(m));
  const research = new ResearchRunner(db, providers, (m) => console.warn(m));
  const app = await buildServer({ config, db, providers, orchestrator, pipelines, research });

  const configured = [...providers.values()].map((p) => `${p.label}: ${p.isConfigured() ? 'configurada' : 'sem chave'}`);
  app.log.info(`IAs → ${configured.join(' | ')}`);
  if (interrupted.rowCount) app.log.warn(`${interrupted.rowCount} solicitação(ões) interrompida(s) no último desligamento foram marcadas como falha.`);

  // Backups interrompidos por desligamento e arquivos de backup ainda não registrados.
  const sync = await syncBackupRegistry(db, config);
  if (sync.interrupted) app.log.warn(`${sync.interrupted} backup(s) interrompido(s) no último desligamento.`);
  if (sync.registered) app.log.info(`${sync.registered} arquivo(s) de backup da pasta registrado(s).`);

  // Backup automático: confere 1 minuto depois de ligar e depois a cada 30 minutos.
  const backups = new BackupScheduler(db, config, (m) => app.log.info(m));
  backups.start();
  const mediaBackups = new StudioMediaBackupScheduler(db, config, (m) => app.log.info(m));
  mediaBackups.start();

  const shutdown = async () => {
    backups.stop();
    mediaBackups.stop();
    await app.close();
    await db.end();
    process.exit(0);
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);

  await app.listen({ port: config.PORT, host: '127.0.0.1' });
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
