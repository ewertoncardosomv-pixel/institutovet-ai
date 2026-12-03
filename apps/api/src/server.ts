import Fastify, { type FastifyInstance } from 'fastify';
import cookie from '@fastify/cookie';
import cors from '@fastify/cors';
import jwt from '@fastify/jwt';
import rateLimit from '@fastify/rate-limit';
import { ZodError } from 'zod';
import type { AppConfig } from './config.js';
import type { Db } from './lib/db.js';
import type { ProviderRegistry } from './ai/registry.js';
import type { Orchestrator } from './ai/orchestrator.js';
import type { PipelineRunner } from './ai/pipeline.js';
import type { ResearchRunner } from './ai/research.js';
import { registerAuth, SESSION_COOKIE } from './lib/auth.js';
import { authRoutes } from './routes/auth.js';
import { userRoutes } from './routes/users.js';
import { aiRoutes } from './routes/ai.js';
import { auditRoutes } from './routes/audit.js';
import { dashboardRoutes } from './routes/dashboard.js';
import { backupRoutes } from './routes/backups.js';
import { contentRoutes } from './routes/content.js';
import { articleRoutes } from './routes/articles.js';
import { trendRoutes } from './routes/trends.js';
import { catalogRoutes } from './routes/catalog.js';
import { marketingRoutes } from './routes/marketing.js';
import { bufferRoutes } from './routes/buffer.js';
import { marketingImageRoutes, marketingCarouselRoutes, marketingVideoRoutes } from './routes/marketing-image.js';
import { marketingComercialRoutes } from './routes/marketing-comercial.js';
import { reportRoutes } from './routes/reports.js';
import { integrationRoutes } from './routes/integrations.js';
import type { StudioRunner } from './studio/agent.js';
import { studioRoutes } from './routes/studio.js';
import { whatsappRoutes } from './routes/whatsapp.js';
import { leadsRoutes } from './routes/leads.js';
import { salesRoutes } from './routes/sales.js';
import { siteRoutes } from './routes/site.js';

export interface AppDeps {
  config: AppConfig;
  db: Db;
  providers: ProviderRegistry;
  orchestrator: Orchestrator;
  /** Linhas de produção (módulo de Artigos). Opcional: se ausente, cada rota cria a sua. */
  pipelines?: PipelineRunner;
  /** Pesquisas com busca na internet (módulo de Tendências). Opcional, como pipelines. */
  research?: ResearchRunner;
  /** Agente central do AI Studio. Opcional, como pipelines. */
  studio?: StudioRunner;
  /** Acesso à internet das integrações (substituível nos testes). */
  fetchFn?: typeof fetch;
}

export async function buildServer(deps: AppDeps): Promise<FastifyInstance> {
  const { config, db } = deps;
  const app = Fastify({
    logger: config.NODE_ENV === 'test' ? false : {
      level: 'info',
      // Nunca registrar cookies de sessão ou cabeçalhos de autorização nos logs.
      redact: ['req.headers.cookie', 'req.headers.authorization'],
    },
    trustProxy: config.NODE_ENV === 'production'
      ? config.TRUST_PROXY.split(',').map((ip) => ip.trim()).filter(Boolean)
      : false,
    bodyLimit: 1024 * 1024,
  });

  await app.register(cookie);
  await app.register(cors, { origin: config.ADMIN_ORIGIN, credentials: true });
  await app.register(rateLimit, { global: false });
  await app.register(jwt, {
    secret: config.JWT_SECRET,
    cookie: { cookieName: SESSION_COOKIE, signed: false },
    sign: { expiresIn: `${config.SESSION_HOURS}h` },
  });
  registerAuth(app, db);

  app.setErrorHandler((err, req, reply) => {
    if (err instanceof ZodError) {
      return reply.code(400).send({
        error: 'Dados inválidos.',
        fields: err.issues.map((i) => ({ field: i.path.join('.'), message: i.message })),
      });
    }
    const status = (err as { statusCode?: number }).statusCode ?? 500;
    if (status >= 500) req.log.error(err);
    return reply.code(status).send({ error: status >= 500 ? 'Erro interno do servidor.' : (err as Error).message });
  });

  app.get('/api/health', async () => {
    await db.query('SELECT 1');
    return { ok: true, database: 'ok', time: new Date().toISOString() };
  });

  await app.register(authRoutes(deps), { prefix: '/api/auth' });
  await app.register(userRoutes(deps), { prefix: '/api/users' });
  await app.register(aiRoutes(deps), { prefix: '/api/ai' });
  await app.register(auditRoutes(deps), { prefix: '/api/audit' });
  await app.register(dashboardRoutes(deps), { prefix: '/api/dashboard' });
  await app.register(backupRoutes(deps), { prefix: '/api/backups' });
  await app.register(contentRoutes(deps), { prefix: '/api/content' });
  await app.register(articleRoutes(deps), { prefix: '/api/articles' });
  await app.register(trendRoutes(deps), { prefix: '/api/trends' });
  await app.register(catalogRoutes(deps), { prefix: '/api/catalog' });
  await app.register(marketingRoutes(deps), { prefix: '/api/marketing' });
  await app.register(bufferRoutes(deps), { prefix: '/api/marketing' });
  await app.register(marketingImageRoutes(deps), { prefix: '/api/marketing' });
  await app.register(marketingCarouselRoutes(deps), { prefix: '/api/marketing' });
  await app.register(marketingVideoRoutes(deps), { prefix: '/api/marketing' });
  await app.register(marketingComercialRoutes(deps), { prefix: '/api/marketing' });
  await app.register(reportRoutes(deps), { prefix: '/api/reports' });
  await app.register(integrationRoutes(deps), { prefix: '/api/integrations' });
  await app.register(siteRoutes(deps), { prefix: '/api/site' });
  await app.register(salesRoutes(deps), { prefix: '/api/sales' });
  await app.register(leadsRoutes(deps), { prefix: '/api/leads' });
  await app.register(whatsappRoutes(deps), { prefix: '/api/whatsapp' });
  await app.register(studioRoutes(deps), { prefix: '/api/studio' });

  return app;
}
