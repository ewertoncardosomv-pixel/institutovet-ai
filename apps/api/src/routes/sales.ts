import type { FastifyPluginAsync } from 'fastify';
import { z } from 'zod';
import type { AppDeps } from '../server.js';
import { audit } from '../lib/audit.js';
import { isoDate } from '../lib/dates.js';
import { runSingleRequest } from '../ai/single.js';
import { HotmartClient, hotmartConfigured } from '../integrations/hotmart.js';
import { previousPeriod, type Period } from '../reports/metrics.js';
import { SALES_SUMMARY_SYSTEM, computeSalesMetrics } from '../sales/metrics.js';
import { runImport } from '../sales/import.js';

const period = z.object({ from: isoDate, to: isoDate });
const days = (p: Period) => (Date.parse(p.to) - Date.parse(p.from)) / 86_400_000;

export const salesRoutes = (deps: AppDeps): FastifyPluginAsync => async (app) => {
  const { db, config, providers } = deps;
  const fetchFn = deps.fetchFn ?? fetch;
  const creds = { clientId: config.HOTMART_CLIENT_ID, clientSecret: config.HOTMART_CLIENT_SECRET, basic: config.HOTMART_BASIC };
  const view = { preHandler: app.requirePermission('sales.view') };
  const running = new Map<string, Promise<void>>();   // importações em andamento neste processo
  app.addHook('onClose', async () => { await Promise.allSettled(running.values()); });

  // Uma importação que ficou "em andamento" porque o sistema foi desligado no meio não volta sozinha.
  await db.query(`UPDATE sales_imports SET status = 'failed', error = 'Interrompida: o sistema foi desligado durante a importação. Importe o período de novo.', finished_at = now() WHERE status = 'running'`);

  app.get('/overview', view, async (req, reply) => {
    const p = period.parse(req.query);
    if (p.to < p.from) return reply.code(400).send({ error: 'A data final deve ser depois da inicial.' });
    if (days(p) > 1100) return reply.code(400).send({ error: 'Escolha um período de até 3 anos.' });
    const prev = previousPeriod(p);
    const [current, before, imports] = await Promise.all([
      computeSalesMetrics(db, p), computeSalesMetrics(db, prev),
      db.query(`SELECT i.*, u.name AS created_by_name FROM sales_imports i LEFT JOIN users u ON u.id = i.created_by ORDER BY i.started_at DESC LIMIT 10`),
    ]);
    return {
      configured: hotmartConfigured(creds), metrics: current,
      previous: { period: prev, currency: before.currency, headline: before.headline },
      imports: imports.rows,
    };
  });

  app.get('/imports/:id', view, async (req, reply) => {
    const { id } = z.object({ id: z.string().uuid() }).parse(req.params);
    const { rows } = await db.query('SELECT * FROM sales_imports WHERE id = $1', [id]);
    if (!rows[0]) return reply.code(404).send({ error: 'Importação não encontrada.' });
    return { import: rows[0] };
  });

  app.post('/import', { preHandler: app.requirePermission('sales.import') }, async (req, reply) => {
    const p = period.parse(req.body);
    if (!hotmartConfigured(creds)) return reply.code(400).send({ error: 'Hotmart não configurada: preencha HOTMART_CLIENT_ID, HOTMART_CLIENT_SECRET e HOTMART_BASIC no .env e reinicie o sistema.' });
    if (p.to < p.from) return reply.code(400).send({ error: 'A data final deve ser depois da inicial.' });
    if (days(p) > 1100) return reply.code(400).send({ error: 'Importe no máximo 3 anos por vez.' });
    const busy = await db.query(`SELECT 1 FROM sales_imports WHERE status = 'running'`);
    if (busy.rowCount) return reply.code(409).send({ error: 'Já existe uma importação em andamento. Aguarde terminar.' });
    const me = req.currentUser!;
    const { rows } = await db.query(`INSERT INTO sales_imports (date_from, date_to, created_by) VALUES ($1, $2, $3) RETURNING *`, [p.from, p.to, me.id]);
    const imp = rows[0];
    await audit(db, { userId: me.id, action: 'sales.import_started', entity: 'sales_imports', entityId: imp.id, ip: req.ip, details: p });
    const job = runImport(db, new HotmartClient(creds, fetchFn), imp.id, p.from, p.to, config.JWT_SECRET)
      .finally(() => running.delete(imp.id));
    running.set(imp.id, job);
    return reply.code(202).send({ import: imp });
  });

  /** Liga um produto da Hotmart a um curso/eBook do catálogo (ou desfaz, com catalogItemId null). */
  app.put('/products/:productId/catalog', { preHandler: [app.requirePermission('sales.view'), app.requirePermission('catalog.edit')] }, async (req, reply) => {
    const { productId } = z.object({ productId: z.coerce.number().int().positive() }).parse(req.params);
    const { catalogItemId } = z.object({ catalogItemId: z.string().uuid().nullable() }).parse(req.body);
    const exists = await db.query('SELECT 1 FROM hotmart_sales WHERE product_id = $1 LIMIT 1', [productId]);
    if (!exists.rowCount) return reply.code(404).send({ error: 'Produto não encontrado nas vendas importadas.' });
    await db.query('UPDATE catalog_items SET hotmart_product_id = NULL WHERE hotmart_product_id = $1', [productId]);
    if (catalogItemId) {
      const r = await db.query('UPDATE catalog_items SET hotmart_product_id = $1 WHERE id = $2', [productId, catalogItemId]);
      if (!r.rowCount) return reply.code(404).send({ error: 'Item do catálogo não encontrado.' });
    }
    await audit(db, { userId: req.currentUser!.id, action: 'sales.product_linked', entity: 'catalog_items', entityId: catalogItemId ?? undefined, ip: req.ip, details: { productId } });
    return { ok: true };
  });

  app.post('/summary', { preHandler: [app.requirePermission('sales.view'), app.requirePermission('ai.use')] }, async (req, reply) => {
    const body = period.extend({ provider: z.string() }).parse(req.body);
    const p = { from: body.from, to: body.to };
    if (p.to < p.from) return reply.code(400).send({ error: 'A data final deve ser depois da inicial.' });
    const provider = providers.get(body.provider);
    if (!provider?.isConfigured()) return reply.code(400).send({ error: 'A IA escolhida não está configurada.' });
    const prev = previousPeriod(p);
    const [current, before] = await Promise.all([computeSalesMetrics(db, p), computeSalesMetrics(db, prev)]);
    if (!current.hasData) return reply.code(400).send({ error: 'Ainda não há vendas importadas. Importe as vendas da Hotmart primeiro.' });
    const data = { periodo: p, atual: current, periodo_anterior: { periodo: prev, moeda: before.currency, principais: before.headline } };
    const result = await runSingleRequest(db, provider, {
      userId: req.currentUser!.id, title: `Análise comercial ${p.from} a ${p.to}`, system: SALES_SUMMARY_SYSTEM,
      prompt: `Dados de vendas (Hotmart) em JSON:\n\n${JSON.stringify(data, null, 1)}`, maxOutputTokens: 2500,
    });
    if (result.status === 'failed' || !result.text) return reply.code(502).send({ error: result.error ?? 'A IA não respondeu.', requestId: result.requestId });
    return { text: result.text, requestId: result.requestId };
  });
};
