import type { FastifyPluginAsync } from 'fastify';
import { z } from 'zod';
import type { AppDeps } from '../server.js';

const query = z.object({
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(200).default(50),
  action: z.string().optional(),
});

export const auditRoutes = ({ db }: AppDeps): FastifyPluginAsync => async (app) => {
  app.get('/', { preHandler: app.requirePermission('audit.view') }, async (req) => {
    const q = query.parse(req.query);
    const params: unknown[] = [];
    let where = '';
    if (q.action) { params.push(`${q.action}%`); where = `WHERE a.action LIKE $1`; }
    const total = await db.query<{ n: string }>(`SELECT count(*) AS n FROM audit_logs a ${where}`, params);
    params.push(q.pageSize, (q.page - 1) * q.pageSize);
    const { rows } = await db.query(`
      SELECT a.id, a.action, a.entity, a.entity_id, a.details, a.ip, a.created_at, u.name AS user_name, u.email AS user_email
        FROM audit_logs a LEFT JOIN users u ON u.id = a.user_id
        ${where}
       ORDER BY a.created_at DESC, a.id DESC
       LIMIT $${params.length - 1} OFFSET $${params.length}`, params);
    return { items: rows, total: Number(total.rows[0]!.n), page: q.page, pageSize: q.pageSize };
  });
};
