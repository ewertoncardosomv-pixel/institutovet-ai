/**
 * Marketing → Buffer: envia ao Buffer um post do calendário cujo texto já foi APROVADO na Central de
 * Conteúdo. O Buffer publica no horário marcado (o computador pode estar desligado nessa hora).
 * Cada envio é um clique de quem tem a permissão "marketing.publish" e fica na auditoria.
 */
import type { FastifyPluginAsync, FastifyReply } from 'fastify';
import { z } from 'zod';
import type { AppDeps } from '../server.js';
import { audit } from '../lib/audit.js';
import { countPendingMarkers, describePendingMarkers } from '../lib/markers.js';
import { BufferClient, checkImageUrl, validateForService, type BufferChannel, type BufferPost } from '../integrations/buffer.js';
import { IntegrationError } from '../integrations/http.js';

const sendBody = z.object({
  version: z.number().int().positive(),
  channelId: z.string().trim().min(1).max(100),
  mode: z.enum(['addToQueue', 'customScheduled', 'shareNow']),
  dueAt: z.string().datetime({ offset: true }).nullable().optional(),
  imageUrl: z.union([z.literal(''), z.string().trim().max(2000)]).optional(),
  instagramType: z.enum(['post', 'story']).default('post'),
});

/** Situações em que o post ainda está "vivo" no Buffer (não pode mandar de novo). */
const ACTIVE = new Set(['draft', 'needs_approval', 'scheduled', 'sending', 'sent']);

export const bufferRoutes = (deps: AppDeps): FastifyPluginAsync => async (app) => {
  const { db, config } = deps;
  const guard = { preHandler: app.requirePermission('marketing.publish') };
  const client = () => new BufferClient(config.BUFFER_API_KEY, deps.fetchFn ?? fetch);
  const configured = () => !!config.BUFFER_API_KEY.trim();

  // Canais mudam pouco: guarda 2 minutos para não consultar o Buffer a cada clique.
  let cache: { at: number; channels: BufferChannel[] } | null = null;
  const channels = async (fresh = false) => {
    if (!fresh && cache && Date.now() - cache.at < 120_000) return cache.channels;
    const list = await client().channels();
    cache = { at: Date.now(), channels: list };
    return list;
  };

  const fail = (reply: FastifyReply, err: unknown) => {
    if (err instanceof IntegrationError) return reply.code(502).send({ error: err.message });
    throw err;
  };

  const savePostState = async (id: string, p: BufferPost) => {
    const published = p.status === 'sent';
    await db.query(
      `UPDATE marketing_posts SET buffer_status = $2, buffer_due_at = $3, buffer_error = $4, buffer_synced_at = now(),
              status = CASE WHEN $5 THEN 'published' ELSE status END,
              published_at = CASE WHEN $5 THEN COALESCE(published_at, $6::timestamptz, now()) ELSE published_at END,
              published_url = CASE WHEN $5 AND $7::text IS NOT NULL THEN $7 ELSE published_url END,
              version = version + 1, updated_at = now()
        WHERE id = $1`,
      [id, p.status, p.dueAt, p.error, published, p.sentAt, p.externalLink],
    );
  };

  app.get('/buffer/channels', guard, async (req, reply) => {
    if (!configured()) return { configured: false, channels: [] };
    const { fresh } = z.object({ fresh: z.coerce.boolean().default(false) }).parse(req.query);
    try {
      return { configured: true, channels: (await channels(fresh)).map(({ id, name, service, avatar, isDisconnected, isLocked }) => ({ id, name, service, avatar, usable: !isDisconnected && !isLocked, isDisconnected, isLocked })) };
    } catch (err) { return fail(reply, err); }
  });

  app.post('/posts/:id/buffer', guard, async (req, reply) => {
    const { id } = z.object({ id: z.string().uuid() }).parse(req.params);
    const b = sendBody.parse(req.body);
    const me = req.currentUser!;
    if (!configured()) return reply.code(400).send({ error: 'Buffer não configurado: preencha BUFFER_API_KEY no .env e reinicie o sistema.' });

    const { rows } = await db.query(
      `SELECT p.id, p.version, p.status, p.topic, p.channel, p.buffer_post_id, p.buffer_status,
              c.id AS content_id, c.status AS content_status, c.body, c.version AS content_version
         FROM marketing_posts p LEFT JOIN content_items c ON c.id = p.content_item_id WHERE p.id = $1`, [id]);
    const post = rows[0];
    if (!post) return reply.code(404).send({ error: 'Post não encontrado.' });
    if (post.version !== b.version) return reply.code(409).send({ error: 'Outra pessoa alterou este post. Recarregue a página.' });
    if (post.status === 'cancelled' || post.status === 'published') return reply.code(409).send({ error: 'Post cancelado ou já publicado não pode ser enviado.' });
    const video = (await db.query<{ video_path: string | null; video_approved_at: string | null }>(
      'SELECT video_path, video_approved_at FROM marketing_posts WHERE id = $1', [id])).rows[0];
    if (video?.video_path) {
      return reply.code(409).send({ error: video.video_approved_at
        ? 'Este post tem vídeo. O envio de vídeo ao Buffer ainda não está disponível: publique pelo Buffer manualmente ou remova o vídeo.'
        : 'Assista e aprove o vídeo do post antes de enviar ao Buffer.' });
    }
    // Regra do projeto: nada vai para as redes sem aprovação humana do texto.
    if (!post.content_id || !['approved', 'published'].includes(post.content_status)) {
      return reply.code(409).send({ error: 'O texto deste post ainda não foi aprovado na Central de Conteúdo. Aprove antes de enviar ao Buffer.' });
    }
    const text = String(post.body ?? '').trim();
    const markers = countPendingMarkers(text);
    if (markers.total) return reply.code(409).send({ error: `O texto ainda tem ${describePendingMarkers(markers)}. Resolva antes de publicar.` });
    if (post.buffer_post_id && ACTIVE.has(post.buffer_status)) {
      return reply.code(409).send({ error: 'Este post já está no Buffer. Para mudar, remova do Buffer primeiro e envie de novo.' });
    }

    const imageUrl = b.imageUrl?.trim() || null;
    if (imageUrl) {
      const bad = checkImageUrl(imageUrl);
      if (bad) return reply.code(400).send({ error: bad });
    }
    if (b.mode === 'customScheduled') {
      if (!b.dueAt) return reply.code(400).send({ error: 'Informe a data e a hora da publicação.' });
      if (Date.parse(b.dueAt) < Date.now() + 5 * 60_000) return reply.code(400).send({ error: 'Escolha um horário pelo menos 5 minutos no futuro.' });
    }

    let channel: BufferChannel | undefined;
    try { channel = (await channels(true)).find((c) => c.id === b.channelId); } catch (err) { return fail(reply, err); }
    if (!channel) return reply.code(400).send({ error: 'Rede não encontrada no Buffer. Atualize a lista de redes.' });
    if (channel.isDisconnected) return reply.code(409).send({ error: `${channel.name} está desconectado no Buffer. Reconecte a rede no Buffer e tente de novo.` });
    if (channel.isLocked) return reply.code(409).send({ error: `${channel.name} está bloqueado no plano do Buffer.` });
    const invalid = validateForService(channel.service, text, imageUrl);
    if (invalid) return reply.code(400).send({ error: invalid });

    let created: BufferPost;
    try {
      created = await client().createPost({
        channelId: channel.id, service: channel.service, text, mode: b.mode, dueAt: b.dueAt ?? null, imageUrl, instagramType: b.instagramType,
      });
    } catch (err) {
      await audit(db, { userId: me.id, action: 'marketing.buffer_failed', entity: 'marketing_post', entityId: id, ip: req.ip,
        details: { channel: channel.name, service: channel.service, error: (err as Error).message.slice(0, 300) } });
      return fail(reply, err);
    }

    await db.query(
      `UPDATE marketing_posts SET media_url = $2, buffer_channel_id = $3, buffer_channel_name = $4, buffer_service = $5,
              buffer_post_id = $6, buffer_status = $7, buffer_due_at = $8, buffer_error = $9, buffer_sent_text = $10,
              buffer_sent_version = $11, buffer_sent_by = $12, buffer_sent_at = now(), buffer_synced_at = now(),
              status = CASE WHEN status IN ('idea', 'in_production') THEN 'ready' ELSE status END,
              version = version + 1, updated_by = $12, updated_at = now()
        WHERE id = $1`,
      [id, imageUrl, channel.id, channel.name, channel.service, created.id, created.status, created.dueAt, created.error, text, post.content_version, me.id],
    );
    if (created.status === 'sent') await savePostState(id, created);
    await audit(db, { userId: me.id, action: 'marketing.buffer_sent', entity: 'marketing_post', entityId: id, ip: req.ip,
      details: { topic: post.topic, channel: channel.name, service: channel.service, mode: b.mode, dueAt: created.dueAt, bufferPostId: created.id, withImage: !!imageUrl } });
    return { buffer: created };
  });

  app.post('/posts/:id/buffer/refresh', guard, async (req, reply) => {
    const { id } = z.object({ id: z.string().uuid() }).parse(req.params);
    const { rows } = await db.query<{ buffer_post_id: string | null }>('SELECT buffer_post_id FROM marketing_posts WHERE id = $1', [id]);
    if (!rows[0]?.buffer_post_id) return reply.code(404).send({ error: 'Este post não foi enviado ao Buffer.' });
    try {
      const p = await client().post(rows[0].buffer_post_id);
      await savePostState(id, p);
      return { buffer: p };
    } catch (err) {
      if (err instanceof IntegrationError && /not ?found|não encontrad/i.test(err.message)) {
        await db.query(`UPDATE marketing_posts SET buffer_status = 'removed', buffer_post_id = NULL, buffer_synced_at = now(), version = version + 1, updated_at = now() WHERE id = $1`, [id]);
        return { buffer: null, removed: true };
      }
      return fail(reply, err);
    }
  });

  /** Atualiza de uma vez a situação de tudo que está agendado ou sendo publicado. */
  app.post('/buffer/sync', guard, async (_req, reply) => {
    if (!configured()) return { updated: 0 };
    const { rows } = await db.query<{ id: string; buffer_post_id: string }>(
      `SELECT id, buffer_post_id FROM marketing_posts WHERE buffer_post_id IS NOT NULL AND buffer_status IN ('scheduled', 'sending', 'draft', 'needs_approval') ORDER BY buffer_due_at NULLS LAST LIMIT 50`);
    let updated = 0;
    try {
      for (const r of rows) { await savePostState(r.id, await client().post(r.buffer_post_id)); updated += 1; }
    } catch (err) { return fail(reply, err); }
    return { updated };
  });

  app.delete('/posts/:id/buffer', guard, async (req, reply) => {
    const { id } = z.object({ id: z.string().uuid() }).parse(req.params);
    const me = req.currentUser!;
    const { rows } = await db.query('SELECT buffer_post_id, buffer_status, buffer_channel_name, topic FROM marketing_posts WHERE id = $1', [id]);
    const p = rows[0];
    if (!p?.buffer_post_id) return reply.code(404).send({ error: 'Este post não está no Buffer.' });
    if (p.buffer_status === 'sent' || p.buffer_status === 'sending') return reply.code(409).send({ error: 'O post já foi (ou está sendo) publicado. Para apagar da rede, faça isso direto no Instagram/Facebook.' });
    try { await client().deletePost(p.buffer_post_id); } catch (err) { return fail(reply, err); }
    await db.query(
      `UPDATE marketing_posts SET buffer_post_id = NULL, buffer_status = 'removed', buffer_due_at = NULL, buffer_synced_at = now(),
              version = version + 1, updated_by = $2, updated_at = now() WHERE id = $1`, [id, me.id]);
    await audit(db, { userId: me.id, action: 'marketing.buffer_removed', entity: 'marketing_post', entityId: id, ip: req.ip,
      details: { topic: p.topic, channel: p.buffer_channel_name } });
    return { removed: true };
  });
};
