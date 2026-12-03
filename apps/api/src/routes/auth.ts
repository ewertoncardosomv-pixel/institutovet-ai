import type { FastifyPluginAsync } from 'fastify';
import { z } from 'zod';
import type { AppDeps } from '../server.js';
import { audit } from '../lib/audit.js';
import { SESSION_COOKIE } from '../lib/auth.js';
import { DUMMY_HASH, hashPassword, MIN_PASSWORD_LENGTH, verifyPassword } from '../lib/passwords.js';

const loginBody = z.object({
  email: z.string().trim().email('E-mail inválido'),
  password: z.string().min(1, 'Informe a senha'),
});

const changePasswordBody = z.object({
  currentPassword: z.string().min(1),
  newPassword: z.string().min(MIN_PASSWORD_LENGTH, `A nova senha precisa ter pelo menos ${MIN_PASSWORD_LENGTH} caracteres`),
});

export const authRoutes = ({ db, config }: AppDeps): FastifyPluginAsync => async (app) => {
  const cookieOptions = {
    path: '/',
    httpOnly: true,
    sameSite: 'strict' as const,
    secure: config.NODE_ENV === 'production',
    maxAge: config.SESSION_HOURS * 3600,
  };

  app.post('/login', {
    // Proteção contra tentativa de senha por força bruta.
    // A contagem é por IP + e-mail: um ataque a uma conta não bloqueia as demais.
    config: {
      rateLimit: {
        max: 10,
        timeWindow: '15 minutes',
        hook: 'preHandler', // roda depois de ler o corpo, para ter o e-mail
        keyGenerator: (req) => {
          const email = (req.body as { email?: unknown } | undefined)?.email;
          return `${req.ip}|${typeof email === 'string' ? email.trim().toLowerCase() : ''}`;
        },
      },
    },
  }, async (req, reply) => {
    const body = loginBody.parse(req.body);
    const { rows } = await db.query<{ id: string; password_hash: string; is_active: boolean }>(
      'SELECT id, password_hash, is_active FROM users WHERE lower(email) = lower($1)', [body.email],
    );
    const user = rows[0];
    const ok = await verifyPassword(body.password, user?.password_hash ?? DUMMY_HASH);
    if (!user || !ok || !user.is_active) {
      await audit(db, { userId: user?.id ?? null, action: 'auth.login_failed', details: { reason: 'invalid_credentials' }, ip: req.ip });
      return reply.code(401).send({ error: 'E-mail ou senha incorretos.' });
    }
    await db.query('UPDATE users SET last_login_at = now() WHERE id = $1', [user.id]);
    await audit(db, { userId: user.id, action: 'auth.login', ip: req.ip });
    const token = await reply.jwtSign({ sub: user.id });
    reply.setCookie(SESSION_COOKIE, token, cookieOptions);
    return { ok: true };
  });

  app.post('/logout', async (req, reply) => {
    try {
      await req.jwtVerify({ onlyCookie: true });
      await audit(db, { userId: req.user.sub, action: 'auth.logout', ip: req.ip });
    } catch { /* sessão já inválida: só limpa o cookie */ }
    reply.clearCookie(SESSION_COOKIE, { path: '/' });
    return { ok: true };
  });

  app.get('/me', { preHandler: app.authenticate }, async (req) => ({ user: req.currentUser }));

  app.post('/change-password', { preHandler: app.authenticate }, async (req, reply) => {
    const body = changePasswordBody.parse(req.body);
    const me = req.currentUser!;
    const { rows } = await db.query<{ password_hash: string }>('SELECT password_hash FROM users WHERE id = $1', [me.id]);
    if (!rows[0] || !(await verifyPassword(body.currentPassword, rows[0].password_hash))) {
      return reply.code(400).send({ error: 'Senha atual incorreta.' });
    }
    await db.query('UPDATE users SET password_hash = $1, updated_at = now() WHERE id = $2', [await hashPassword(body.newPassword), me.id]);
    await audit(db, { userId: me.id, action: 'auth.password_changed', entity: 'user', entityId: me.id, ip: req.ip });
    return { ok: true };
  });
};
