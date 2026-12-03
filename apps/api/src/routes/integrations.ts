import type { FastifyPluginAsync } from 'fastify';
import { z } from 'zod';
import type { AppDeps } from '../server.js';
import { audit } from '../lib/audit.js';
import { HotmartClient, hotmartConfigured } from '../integrations/hotmart.js';
import { CloudflareClient } from '../integrations/cloudflare.js';
import { IntegrationError } from '../integrations/http.js';
import { BufferClient } from '../integrations/buffer.js';

type Name = 'hotmart' | 'cloudflare' | 'buffer';

export const integrationRoutes = (deps: AppDeps): FastifyPluginAsync => async (app) => {
  const { db, config } = deps;
  const fetchFn = deps.fetchFn ?? fetch;
  const guard = { preHandler: app.requirePermission('integrations.manage') };

  const configured: Record<Name, boolean> = {
    hotmart: hotmartConfigured({ clientId: config.HOTMART_CLIENT_ID, clientSecret: config.HOTMART_CLIENT_SECRET, basic: config.HOTMART_BASIC }),
    cloudflare: !!(config.CLOUDFLARE_API_TOKEN.trim() && config.CLOUDFLARE_ACCOUNT_ID.trim()),
    buffer: !!config.BUFFER_API_KEY.trim(),
  };

  app.get('/', guard, async () => {
    const { rows } = await db.query(
      `SELECT DISTINCT ON (t.integration) t.integration, t.ok, t.message, t.details, t.tested_at, u.name AS tested_by_name
         FROM integration_tests t LEFT JOIN users u ON u.id = t.tested_by
        ORDER BY t.integration, t.tested_at DESC`,
    );
    const last = Object.fromEntries(rows.map((r) => [r.integration, r]));
    return {
      integrations: (['hotmart', 'cloudflare', 'buffer'] as Name[]).map((name) => ({ name, configured: configured[name], lastTest: last[name] ?? null })),
    };
  });

  app.post('/:name/test', guard, async (req, reply) => {
    const { name } = z.object({ name: z.enum(['hotmart', 'cloudflare', 'buffer']) }).parse(req.params);
    if (!configured[name]) {
      return reply.code(400).send({ error: {
        hotmart: 'Hotmart não configurada: preencha HOTMART_CLIENT_ID, HOTMART_CLIENT_SECRET e HOTMART_BASIC no .env e reinicie o sistema.',
        cloudflare: 'Cloudflare não configurado: preencha CLOUDFLARE_API_TOKEN e CLOUDFLARE_ACCOUNT_ID no .env e reinicie o sistema.',
        buffer: 'Buffer não configurado: preencha BUFFER_API_KEY no .env e reinicie o sistema.',
      }[name] });
    }
    let ok = true;
    let message: string;
    let details: Record<string, unknown> | null = null;
    try {
      const result = name === 'hotmart'
        ? await new HotmartClient({ clientId: config.HOTMART_CLIENT_ID, clientSecret: config.HOTMART_CLIENT_SECRET, basic: config.HOTMART_BASIC }, fetchFn).test()
        : name === 'cloudflare'
          ? await new CloudflareClient(config.CLOUDFLARE_API_TOKEN, config.CLOUDFLARE_ACCOUNT_ID, fetchFn).test()
          : await new BufferClient(config.BUFFER_API_KEY, fetchFn).test();
      message = result.message;
      details = result.details;
    } catch (err) {
      ok = false;
      message = err instanceof IntegrationError ? err.message : `Erro inesperado: ${(err as Error).message}`;
    }
    const me = req.currentUser!;
    const { rows } = await db.query(
      `INSERT INTO integration_tests (integration, ok, message, details, tested_by) VALUES ($1, $2, $3, $4, $5) RETURNING integration, ok, message, details, tested_at`,
      [name, ok, message, details ? JSON.stringify(details) : null, me.id],
    );
    await audit(db, { userId: me.id, action: 'integration.tested', entity: 'integration', ip: req.ip, details: { integration: name, ok, message } });
    return { test: { ...rows[0], tested_by_name: me.name } };
  });
};
