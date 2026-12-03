/**
 * Atendimento por WhatsApp. O webhook é público (a Meta chama), protegido pela assinatura HMAC.
 * As demais rotas exigem login e permissão. Nenhuma mensagem é enviada sem uma pessoa clicar em enviar.
 */
import type { FastifyPluginAsync, FastifyRequest } from 'fastify';
import { z } from 'zod';
import type { AppDeps } from '../server.js';
import type { Db } from '../lib/db.js';
import { audit } from '../lib/audit.js';
import { countPendingMarkers } from '../lib/markers.js';
import { runSingleRequest } from '../ai/single.js';
import { itemSheet } from '../catalog/copy.js';
import { loadCatalogItem } from './catalog.js';
import { brazilPhoneVariants, firstName } from '../leads/rules.js';
import {
  MAX_TEXT, REPLY_SYSTEM, WINDOW_MS, WaError, isOptOut, parseWebhook, phoneInfo, sendText, validSignature, waConfigured,
  type InboundMessage, type StatusUpdate, type WaConfig,
} from '../whatsapp/cloud.js';

const STATUS_RANK: Record<string, number> = { sending: 0, sent: 1, delivered: 2, read: 3 };

async function leadEvent(db: Db, leadId: string, kind: string, text: string, userId: string | null = null) {
  await db.query('INSERT INTO lead_events (lead_id, kind, text, created_by) VALUES ($1, $2, $3, $4)', [leadId, kind, text.slice(0, 1000), userId]);
}

/** Encontra o interessado pelo número (com e sem o nono dígito) ou cria um novo, de origem WhatsApp. */
async function leadFor(db: Db, waId: string, profileName: string): Promise<string> {
  const variants = brazilPhoneVariants(waId);
  const found = await db.query('SELECT id FROM leads WHERE anonymized_at IS NULL AND phone = ANY($1) ORDER BY created_at LIMIT 1', [variants]);
  if (found.rows[0]) return found.rows[0].id;
  // Guarda o número no formato com o nono dígito (padrão do cadastro manual), para não duplicar depois.
  const phone = variants.find((v) => v.length === 14 && v.startsWith('+55')) ?? variants[0]!;
  const { rows } = await db.query(
    `INSERT INTO leads (name, phone, source, notes) VALUES ($1, $2, 'whatsapp', '') RETURNING id`,
    [profileName.trim() || 'Contato do WhatsApp', phone]);
  await leadEvent(db, rows[0].id, 'created', 'Origem: WhatsApp (primeira mensagem recebida)');
  return rows[0].id;
}

async function handleInbound(db: Db, m: InboundMessage) {
  const conv = await db.query(
    `INSERT INTO wa_conversations (wa_id, contact_name) VALUES ($1, $2)
     ON CONFLICT (wa_id) DO UPDATE SET contact_name = COALESCE(NULLIF(EXCLUDED.contact_name, ''), wa_conversations.contact_name)
     RETURNING *`, [m.waId, m.profileName]);
  const c = conv.rows[0];
  const ins = await db.query(
    `INSERT INTO wa_messages (conversation_id, wa_message_id, direction, type, body, status, sent_at)
     VALUES ($1, $2, 'in', $3, $4, 'received', $5) ON CONFLICT (wa_message_id) DO NOTHING RETURNING id`,
    [c.id, m.messageId, m.type, m.text, m.timestamp]);
  if (!ins.rowCount) return;   // a Meta reenviou uma mensagem já registrada
  const leadId: string = c.lead_id ?? await leadFor(db, m.waId, m.profileName);
  const optOut = m.type === 'text' && isOptOut(m.text);
  await db.query(
    `UPDATE wa_conversations SET lead_id = $2, unread = unread + 1,
            last_inbound_at = GREATEST(COALESCE(last_inbound_at, $3), $3), last_message_at = GREATEST(COALESCE(last_message_at, $3), $3),
            opted_out_at = CASE WHEN $4 THEN $3 ELSE opted_out_at END
      WHERE id = $1`, [c.id, leadId, m.timestamp, optOut]);
  await db.query(`UPDATE leads SET last_contact_at = GREATEST(COALESCE(last_contact_at, $2), $2), updated_at = now() WHERE id = $1`, [leadId, m.timestamp]);
  await leadEvent(db, leadId, 'whatsapp_in', m.text);
  if (optOut) {
    await db.query(`UPDATE leads SET do_not_contact = true, consent_marketing = false, consent_at = NULL, version = version + 1, updated_at = now() WHERE id = $1`, [leadId]);
    await leadEvent(db, leadId, 'consent', 'Pediu para não receber mais mensagens (opt-out pelo WhatsApp).');
  }
}

async function handleStatus(db: Db, s: StatusUpdate) {
  if (s.status === 'failed') {
    await db.query(`UPDATE wa_messages SET status = 'failed', error = $2 WHERE wa_message_id = $1`, [s.messageId, s.error ?? 'Falha informada pela Meta.']);
    return;
  }
  const rank = STATUS_RANK[s.status];
  if (rank === undefined) return;
  // Só avança (sent → delivered → read); a Meta pode entregar os avisos fora de ordem.
  await db.query(
    `UPDATE wa_messages SET status = $2 WHERE wa_message_id = $1 AND status <> 'failed'
        AND (CASE status WHEN 'sending' THEN 0 WHEN 'sent' THEN 1 WHEN 'delivered' THEN 2 WHEN 'read' THEN 3 ELSE -1 END) < $3`,
    [s.messageId, s.status, rank]);
}

export const whatsappRoutes = (deps: AppDeps): FastifyPluginAsync => async (app) => {
  const { db, config, providers } = deps;
  const fetchFn = deps.fetchFn ?? fetch;
  const wa: WaConfig = {
    token: config.WHATSAPP_TOKEN, phoneNumberId: config.WHATSAPP_PHONE_NUMBER_ID, appSecret: config.WHATSAPP_APP_SECRET,
    verifyToken: config.WHATSAPP_VERIFY_TOKEN, graphVersion: config.WHATSAPP_GRAPH_VERSION,
  };
  const view = { preHandler: app.requirePermission('whatsapp.view') };

  // Corpo cru guardado só nas rotas do WhatsApp: a assinatura da Meta é calculada sobre os bytes exatos.
  app.addContentTypeParser('application/json', { parseAs: 'buffer' }, (req, body, done) => {
    (req as FastifyRequest & { rawBody?: Buffer }).rawBody = body as Buffer;
    try { done(null, (body as Buffer).length ? JSON.parse((body as Buffer).toString('utf8')) : {}); }
    catch { const e = new Error('JSON inválido.') as Error & { statusCode: number }; e.statusCode = 400; done(e, undefined); }
  });

  app.get('/webhook', async (req, reply) => {
    const q = req.query as Record<string, string | undefined>;
    if (q['hub.mode'] === 'subscribe' && wa.verifyToken && q['hub.verify_token'] === wa.verifyToken && q['hub.challenge']) {
      return reply.type('text/plain').send(q['hub.challenge']);
    }
    return reply.code(403).send({ error: 'Verificação recusada.' });
  });

  app.post('/webhook', { config: { rateLimit: { max: 600, timeWindow: '1 minute' } } }, async (req, reply) => {
    const raw = (req as FastifyRequest & { rawBody?: Buffer }).rawBody;
    if (!waConfigured(wa) || !raw || !validSignature(raw, req.headers['x-hub-signature-256'] as string | undefined, wa.appSecret)) {
      req.log.warn('WhatsApp: webhook com assinatura inválida ou integração não configurada.');
      return reply.code(401).send({ error: 'Assinatura inválida.' });
    }
    const parsed = parseWebhook(req.body, wa.phoneNumberId);
    for (const m of parsed.messages) await handleInbound(db, m);
    for (const s of parsed.statuses) await handleStatus(db, s);
    return { ok: true };
  });

  app.get('/status', view, async () => ({
    configured: waConfigured(wa),
    missing: (['WHATSAPP_TOKEN', 'WHATSAPP_PHONE_NUMBER_ID', 'WHATSAPP_APP_SECRET', 'WHATSAPP_VERIFY_TOKEN'] as const).filter((k) => !config[k]),
    graphVersion: wa.graphVersion,
  }));

  app.post('/test', { preHandler: app.requirePermission('integrations.manage') }, async (req, reply) => {
    if (!wa.token || !wa.phoneNumberId) return reply.code(400).send({ error: 'Preencha WHATSAPP_TOKEN e WHATSAPP_PHONE_NUMBER_ID no .env e reinicie o sistema.' });
    try {
      const info = await phoneInfo(wa, fetchFn);
      await audit(db, { userId: req.currentUser!.id, action: 'integration.tested', entity: 'integrations', ip: req.ip, details: { integration: 'whatsapp', ok: true } });
      return { ok: true, ...info };
    } catch (e) {
      return reply.code(e instanceof WaError ? e.status : 502).send({ error: (e as Error).message });
    }
  });

  app.get('/conversations', view, async () => {
    const { rows } = await db.query(
      `SELECT c.id, c.wa_id, c.contact_name, c.lead_id, l.name AS lead_name, l.stage AS lead_stage, c.unread, c.last_message_at, c.last_inbound_at,
              c.opted_out_at, (c.last_inbound_at > now() - interval '24 hours') AS window_open,
              (SELECT json_build_object('direction', m.direction, 'body', left(m.body, 140), 'status', m.status)
                 FROM wa_messages m WHERE m.conversation_id = c.id ORDER BY m.sent_at DESC LIMIT 1) AS last
         FROM wa_conversations c LEFT JOIN leads l ON l.id = c.lead_id
        WHERE c.wa_id NOT LIKE 'anonimizado-%'
        ORDER BY c.last_message_at DESC NULLS LAST LIMIT 200`);
    return { conversations: rows };
  });

  async function loadConversation(id: string) {
    const { rows } = await db.query(
      `SELECT c.*, l.name AS lead_name, l.stage AS lead_stage, l.catalog_item_id, l.do_not_contact, l.anonymized_at,
              (c.last_inbound_at > now() - interval '24 hours') AS window_open
         FROM wa_conversations c LEFT JOIN leads l ON l.id = c.lead_id WHERE c.id = $1`, [id]);
    return rows[0] ?? null;
  }

  app.get('/conversations/:id', view, async (req, reply) => {
    const { id } = z.object({ id: z.string().uuid() }).parse(req.params);
    const conv = await loadConversation(id);
    if (!conv) return reply.code(404).send({ error: 'Conversa não encontrada.' });
    const msgs = await db.query(
      `SELECT m.id, m.direction, m.type, m.body, m.status, m.error, m.sent_at, m.ai_request_id, u.name AS sent_by_name
         FROM wa_messages m LEFT JOIN users u ON u.id = m.sent_by WHERE m.conversation_id = $1 ORDER BY m.sent_at, m.created_at LIMIT 500`, [id]);
    await db.query('UPDATE wa_conversations SET unread = 0 WHERE id = $1', [id]);
    return { conversation: conv, messages: msgs.rows };
  });

  app.post('/conversations/:id/send', { preHandler: [app.requirePermission('whatsapp.view'), app.requirePermission('whatsapp.send')] }, async (req, reply) => {
    const { id } = z.object({ id: z.string().uuid() }).parse(req.params);
    const b = z.object({ text: z.string().trim().min(1, 'Escreva a mensagem.').max(MAX_TEXT), aiRequestId: z.string().uuid().nullable().default(null) }).parse(req.body);
    if (!waConfigured(wa)) return reply.code(400).send({ error: 'WhatsApp não configurado no .env.' });
    const conv = await loadConversation(id);
    if (!conv || conv.wa_id.startsWith('anonimizado-')) return reply.code(404).send({ error: 'Conversa não encontrada.' });
    if (countPendingMarkers(b.text).total > 0) return reply.code(400).send({ error: 'A mensagem ainda tem marcações [INFORMAÇÃO NECESSÁRIA] / [FONTE NECESSÁRIA]. Complete antes de enviar.' });
    if (conv.opted_out_at && !(conv.last_inbound_at > conv.opted_out_at)) {
      return reply.code(409).send({ error: 'Esta pessoa pediu para não receber mais mensagens. Só responda se ela escrever de novo.' });
    }
    if (!conv.last_inbound_at || Date.now() - new Date(conv.last_inbound_at).getTime() > WINDOW_MS) {
      return reply.code(409).send({ error: 'Passaram mais de 24 horas desde a última mensagem desta pessoa. Pela regra do WhatsApp, agora só é possível enviar um modelo aprovado pela Meta (ainda não disponível neste sistema).' });
    }
    const me = req.currentUser!;
    const ins = await db.query(
      `INSERT INTO wa_messages (conversation_id, direction, body, status, ai_request_id, sent_by) VALUES ($1, 'out', $2, 'sending', $3, $4) RETURNING id`,
      [id, b.text, b.aiRequestId, me.id]);
    const msgId = ins.rows[0].id;
    try {
      const waMessageId = await sendText(wa, conv.wa_id, b.text, fetchFn);
      await db.query(`UPDATE wa_messages SET wa_message_id = $2, status = 'sent' WHERE id = $1`, [msgId, waMessageId]);
    } catch (e) {
      await db.query(`UPDATE wa_messages SET status = 'failed', error = $2 WHERE id = $1`, [msgId, (e as Error).message]);
      return reply.code(e instanceof WaError ? e.status : 502).send({ error: (e as Error).message });
    }
    await db.query('UPDATE wa_conversations SET last_message_at = now() WHERE id = $1', [id]);
    if (conv.lead_id) {
      await db.query(`UPDATE leads SET last_contact_at = now(), stage = CASE WHEN stage = 'novo' THEN 'contato' ELSE stage END,
                      version = version + 1, updated_at = now() WHERE id = $1`, [conv.lead_id]);
      if (conv.lead_stage === 'novo') await db.query(`INSERT INTO lead_events (lead_id, kind, from_stage, to_stage, text, created_by) VALUES ($1, 'stage', 'novo', 'contato', 'Primeira resposta pelo WhatsApp.', $2)`, [conv.lead_id, me.id]);
      await leadEvent(db, conv.lead_id, 'whatsapp_out', b.text, me.id);
    }
    await audit(db, { userId: me.id, action: 'whatsapp.message_sent', entity: 'wa_conversations', entityId: id, ip: req.ip, details: { fromAi: !!b.aiRequestId } });
    return { ok: true, messageId: msgId };
  });

  /** Resposta sugerida pela IA. Nunca é enviada sozinha. */
  app.post('/conversations/:id/suggest', { preHandler: [app.requirePermission('whatsapp.view'), app.requirePermission('ai.use')] }, async (req, reply) => {
    const { id } = z.object({ id: z.string().uuid() }).parse(req.params);
    const { provider: providerId } = z.object({ provider: z.string() }).parse(req.body);
    const conv = await loadConversation(id);
    if (!conv || conv.wa_id.startsWith('anonimizado-')) return reply.code(404).send({ error: 'Conversa não encontrada.' });
    const provider = providers.get(providerId);
    if (!provider?.isConfigured()) return reply.code(400).send({ error: 'A IA escolhida não está configurada.' });
    const msgs = await db.query(
      `SELECT direction, body FROM wa_messages WHERE conversation_id = $1 AND status <> 'failed' AND body <> '' ORDER BY sent_at DESC LIMIT 15`, [id]);
    if (!msgs.rows.some((m) => m.direction === 'in')) return reply.code(400).send({ error: 'Ainda não há mensagem da pessoa para responder.' });
    const item = conv.catalog_item_id ? await loadCatalogItem(db, conv.catalog_item_id) : null;
    const name = firstName(conv.lead_name && conv.lead_name !== 'Contato do WhatsApp' ? conv.lead_name : conv.contact_name);
    const prompt = [
      `Primeiro nome da pessoa: ${name || '(não informado)'}`,
      item ? `Ficha do curso/livro de interesse:\n${itemSheet(item)}` : 'Curso/livro de interesse: ainda não identificado. Se a pessoa perguntou de um curso, use [INFORMAÇÃO NECESSÁRIA: ...] para os detalhes.',
      `Conversa (mais antiga primeiro):\n${msgs.rows.reverse().map((m) => `${m.direction === 'in' ? 'Pessoa' : 'InstitutoVet'}: ${m.body}`).join('\n')}`,
    ].join('\n\n');
    const result = await runSingleRequest(db, provider, { userId: req.currentUser!.id, title: 'Resposta de WhatsApp', system: REPLY_SYSTEM, prompt, maxOutputTokens: 900 });
    if (result.status === 'failed' || !result.text) return reply.code(502).send({ error: result.error ?? 'A IA não respondeu.', requestId: result.requestId });
    return { text: result.text.trim(), pending: countPendingMarkers(result.text).total, requestId: result.requestId };
  });
};
