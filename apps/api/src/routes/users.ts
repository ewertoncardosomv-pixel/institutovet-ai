import type { FastifyPluginAsync } from 'fastify';
import { z } from 'zod';
import type { AppDeps } from '../server.js';
import { audit } from '../lib/audit.js';
import { PERMISSIONS, isPermission } from '../lib/permissions.js';
import { hashPassword, MIN_PASSWORD_LENGTH } from '../lib/passwords.js';

const permissionList = z.array(z.string()).refine((arr) => arr.every(isPermission), 'Permissão desconhecida');

const createBody = z.object({
  name: z.string().trim().min(2, 'Informe o nome'),
  email: z.string().trim().email('E-mail inválido'),
  password: z.string().min(MIN_PASSWORD_LENGTH, `A senha precisa ter pelo menos ${MIN_PASSWORD_LENGTH} caracteres`),
  isSuperadmin: z.boolean().default(false),
  permissions: permissionList.default([]),
});

const updateBody = z.object({
  name: z.string().trim().min(2).optional(),
  isActive: z.boolean().optional(),
  isSuperadmin: z.boolean().optional(),
  permissions: permissionList.optional(),
});

const resetBody = z.object({
  password: z.string().min(MIN_PASSWORD_LENGTH, `A senha precisa ter pelo menos ${MIN_PASSWORD_LENGTH} caracteres`),
});

const idParam = z.object({ id: z.string().uuid() });

interface UserRow {
  id: string; name: string; email: string; is_superadmin: boolean; is_active: boolean;
  last_login_at: Date | null; created_at: Date; permissions: string[];
}

export const userRoutes = ({ db }: AppDeps): FastifyPluginAsync => async (app) => {
  const guard = { preHandler: app.requirePermission('users.manage') };

  async function getUser(id: string): Promise<UserRow | undefined> {
    const { rows } = await db.query<UserRow>(`
      SELECT u.id, u.name, u.email, u.is_superadmin, u.is_active, u.last_login_at, u.created_at,
             COALESCE(array_agg(p.permission ORDER BY p.permission) FILTER (WHERE p.permission IS NOT NULL), '{}') AS permissions
        FROM users u LEFT JOIN user_permissions p ON p.user_id = u.id
       WHERE u.id = $1 GROUP BY u.id`, [id]);
    return rows[0];
  }

  async function activeSuperadminCount(): Promise<number> {
    const { rows } = await db.query<{ n: string }>('SELECT count(*) AS n FROM users WHERE is_superadmin AND is_active');
    return Number(rows[0]!.n);
  }

  app.get('/permissions', guard, async () => ({
    permissions: Object.entries(PERMISSIONS).map(([key, label]) => ({ key, label })),
  }));

  app.get('/', guard, async () => {
    const { rows } = await db.query<UserRow>(`
      SELECT u.id, u.name, u.email, u.is_superadmin, u.is_active, u.last_login_at, u.created_at,
             COALESCE(array_agg(p.permission ORDER BY p.permission) FILTER (WHERE p.permission IS NOT NULL), '{}') AS permissions
        FROM users u LEFT JOIN user_permissions p ON p.user_id = u.id
       GROUP BY u.id ORDER BY u.name`);
    return { users: rows };
  });

  app.post('/', guard, async (req, reply) => {
    const body = createBody.parse(req.body);
    const exists = await db.query('SELECT 1 FROM users WHERE lower(email) = lower($1)', [body.email]);
    if (exists.rowCount) return reply.code(409).send({ error: 'Já existe um usuário com esse e-mail.' });

    const client = await db.connect();
    try {
      await client.query('BEGIN');
      const { rows } = await client.query<{ id: string }>(
        `INSERT INTO users (name, email, password_hash, is_superadmin) VALUES ($1, $2, $3, $4) RETURNING id`,
        [body.name, body.email, await hashPassword(body.password), body.isSuperadmin],
      );
      const id = rows[0]!.id;
      for (const p of body.permissions) {
        await client.query('INSERT INTO user_permissions (user_id, permission) VALUES ($1, $2)', [id, p]);
      }
      await client.query('COMMIT');
      await audit(db, {
        userId: req.currentUser!.id, action: 'user.created', entity: 'user', entityId: id, ip: req.ip,
        details: { email: body.email, isSuperadmin: body.isSuperadmin, permissions: body.permissions },
      });
      return reply.code(201).send({ user: await getUser(id) });
    } catch (err) {
      await client.query('ROLLBACK');
      throw err;
    } finally {
      client.release();
    }
  });

  app.patch('/:id', guard, async (req, reply) => {
    const { id } = idParam.parse(req.params);
    const body = updateBody.parse(req.body);
    const me = req.currentUser!;
    const before = await getUser(id);
    if (!before) return reply.code(404).send({ error: 'Usuário não encontrado.' });

    if (id === me.id && (body.isActive === false || body.isSuperadmin === false)) {
      return reply.code(400).send({ error: 'Você não pode desativar a própria conta nem remover o próprio acesso de superadministrador.' });
    }
    if ((body.isSuperadmin !== undefined || body.isActive !== undefined) && !me.isSuperadmin) {
      if (body.isSuperadmin === true || before.is_superadmin) {
        return reply.code(403).send({ error: 'Somente um superadministrador pode alterar superadministradores.' });
      }
    }
    const losingSuper = before.is_superadmin && before.is_active && (body.isSuperadmin === false || body.isActive === false);
    if (losingSuper && (await activeSuperadminCount()) <= 1) {
      return reply.code(400).send({ error: 'O sistema precisa manter pelo menos um superadministrador ativo.' });
    }

    const client = await db.connect();
    try {
      await client.query('BEGIN');
      await client.query(
        `UPDATE users SET name = COALESCE($2, name), is_active = COALESCE($3, is_active),
                          is_superadmin = COALESCE($4, is_superadmin), updated_at = now() WHERE id = $1`,
        [id, body.name ?? null, body.isActive ?? null, body.isSuperadmin ?? null],
      );
      if (body.permissions) {
        await client.query('DELETE FROM user_permissions WHERE user_id = $1', [id]);
        for (const p of body.permissions) {
          await client.query('INSERT INTO user_permissions (user_id, permission) VALUES ($1, $2)', [id, p]);
        }
      }
      await client.query('COMMIT');
    } catch (err) {
      await client.query('ROLLBACK');
      throw err;
    } finally {
      client.release();
    }
    const after = await getUser(id);
    await audit(db, {
      userId: me.id, action: 'user.updated', entity: 'user', entityId: id, ip: req.ip,
      details: {
        before: { name: before.name, isActive: before.is_active, isSuperadmin: before.is_superadmin, permissions: before.permissions },
        after: { name: after!.name, isActive: after!.is_active, isSuperadmin: after!.is_superadmin, permissions: after!.permissions },
      },
    });
    return { user: after };
  });

  app.post('/:id/reset-password', guard, async (req, reply) => {
    const { id } = idParam.parse(req.params);
    const body = resetBody.parse(req.body);
    const target = await getUser(id);
    if (!target) return reply.code(404).send({ error: 'Usuário não encontrado.' });
    if (target.is_superadmin && !req.currentUser!.isSuperadmin) {
      return reply.code(403).send({ error: 'Somente um superadministrador pode redefinir a senha de outro superadministrador.' });
    }
    await db.query('UPDATE users SET password_hash = $1, updated_at = now() WHERE id = $2', [await hashPassword(body.password), id]);
    await audit(db, { userId: req.currentUser!.id, action: 'user.password_reset', entity: 'user', entityId: id, ip: req.ip });
    return { ok: true };
  });
};
