import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { Db } from './db.js';
import { PERMISSIONS, type Permission } from './permissions.js';

export const SESSION_COOKIE = 'ivai_session';

export interface CurrentUser {
  id: string;
  name: string;
  email: string;
  isSuperadmin: boolean;
  permissions: Permission[];
}

declare module 'fastify' {
  interface FastifyRequest {
    currentUser: CurrentUser | null;
  }
  interface FastifyInstance {
    authenticate: (req: FastifyRequest, reply: FastifyReply) => Promise<void>;
    requirePermission: (perm: Permission) => (req: FastifyRequest, reply: FastifyReply) => Promise<void>;
  }
}

declare module '@fastify/jwt' {
  interface FastifyJWT {
    payload: { sub: string };
    user: { sub: string };
  }
}

/** Carrega o usuário do banco a cada requisição: desativar alguém corta o acesso na hora. */
export async function loadUser(db: Db, id: string): Promise<CurrentUser | null> {
  const { rows } = await db.query<{
    id: string; name: string; email: string; is_superadmin: boolean; is_active: boolean;
  }>('SELECT id, name, email, is_superadmin, is_active FROM users WHERE id = $1', [id]);
  const u = rows[0];
  if (!u || !u.is_active) return null;
  let permissions: Permission[];
  if (u.is_superadmin) {
    permissions = Object.keys(PERMISSIONS) as Permission[];
  } else {
    const p = await db.query<{ permission: Permission }>(
      'SELECT permission FROM user_permissions WHERE user_id = $1 ORDER BY permission', [id],
    );
    permissions = p.rows.map((r) => r.permission);
  }
  return { id: u.id, name: u.name, email: u.email, isSuperadmin: u.is_superadmin, permissions };
}

export function hasPermission(user: CurrentUser, perm: Permission): boolean {
  return user.isSuperadmin || user.permissions.includes(perm);
}

export function registerAuth(app: FastifyInstance, db: Db): void {
  app.decorateRequest('currentUser', null);

  app.decorate('authenticate', async (req: FastifyRequest, reply: FastifyReply) => {
    try {
      await req.jwtVerify({ onlyCookie: true });
    } catch {
      return reply.code(401).send({ error: 'Sessão inválida ou expirada. Entre novamente.' });
    }
    const user = await loadUser(db, req.user.sub);
    if (!user) {
      reply.clearCookie(SESSION_COOKIE, { path: '/' });
      return reply.code(401).send({ error: 'Usuário inativo ou inexistente.' });
    }
    req.currentUser = user;
  });

  app.decorate('requirePermission', (perm: Permission) => async (req: FastifyRequest, reply: FastifyReply) => {
    await app.authenticate(req, reply);
    if (reply.sent) return;
    if (!req.currentUser || !hasPermission(req.currentUser, perm)) {
      return reply.code(403).send({ error: `Sem permissão: ${PERMISSIONS[perm]}.` });
    }
  });
}
