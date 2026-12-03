import type { FastifyPluginAsync } from 'fastify';
import type { AppDeps } from '../server.js';
import { audit } from '../lib/audit.js';
import { backupDir, createBackup, findPgTool } from '../backup/backup.js';

export const backupRoutes = ({ db, config }: AppDeps): FastifyPluginAsync => async (app) => {
  const guard = { preHandler: app.requirePermission('backup.manage') };

  app.get('/', guard, async () => {
    const { rows } = await db.query(
      `SELECT b.id, b.kind, b.status, b.file_name, b.size_bytes, b.sha256, b.copy_path, b.copy_error, b.error,
              b.started_at, b.finished_at, u.name AS created_by_name
         FROM backups b LEFT JOIN users u ON u.id = b.created_by
        ORDER BY b.started_at DESC LIMIT 100`,
    );
    const last = await db.query<{ finished_at: Date }>(
      `SELECT finished_at FROM backups WHERE status IN ('completed', 'pruned') ORDER BY finished_at DESC LIMIT 1`,
    );
    const lastAt = last.rows[0]?.finished_at ?? null;
    let toolError: string | null = null;
    try { findPgTool('pg_dump', config); findPgTool('pg_restore', config); } catch (err) { toolError = (err as Error).message; }

    return {
      items: rows,
      settings: {
        dir: backupDir(config),
        copyDir: config.BACKUP_COPY_DIR || null,
        intervalHours: config.BACKUP_INTERVAL_HOURS,
        keep: config.BACKUP_KEEP,
      },
      status: {
        lastSuccessAt: lastAt,
        // Próximo automático: quando o último fizer BACKUP_INTERVAL_HOURS (o agendador confere a cada 30 min).
        nextDueAt: lastAt ? new Date(new Date(lastAt).getTime() + config.BACKUP_INTERVAL_HOURS * 3600_000) : null,
        overdue: !lastAt || Date.now() - new Date(lastAt).getTime() > 2 * config.BACKUP_INTERVAL_HOURS * 3600_000,
        toolError,
      },
    };
  });

  app.post('/', guard, async (req, reply) => {
    await audit(db, { userId: req.currentUser!.id, action: 'backup.requested', entity: 'backup', ip: req.ip });
    const result = await createBackup(db, config, { kind: 'manual', userId: req.currentUser!.id });
    return reply.code(result.status === 'completed' ? 201 : 500).send({ backup: result });
  });
};
