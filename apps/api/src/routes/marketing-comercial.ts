/** Comercial vertical de 15 s para o post: gera em segundo plano e grava como vídeo do post, aguardando aprovação. */
import path from 'node:path';
import type { FastifyPluginAsync } from 'fastify';
import { z } from 'zod';
import type { AppDeps } from '../server.js';
import { audit } from '../lib/audit.js';
import { openaiImageGenerator, type ImageGenerator } from '../integrations/image.js';
import { openaiSpeechSynthesizer, type SpeechSynthesizer } from '../integrations/speech.js';
import { generateCommercial, type CommercialDeps } from '../studio/comercial.js';
import type { AIProvider } from '../ai/types.js';

/** Permite trocar IA de roteiro, imagem e voz nos testes, sem chamar APIs pagas. */
let overrides: Partial<CommercialDeps> | null = null;
export function setCommercialDepsForTests(o: Partial<CommercialDeps> | null) { overrides = o; }

type JobState = { state: 'running' | 'ready' | 'error'; message: string | null; startedAt: number };
const jobs = new Map<string, JobState>();

export const marketingComercialRoutes = ({ db, config, providers }: AppDeps): FastifyPluginAsync => async (app) => {
  const viewGuard = { preHandler: app.authenticate };
  const editGuard = { preHandler: app.requirePermission('marketing.edit') };
  const mediaRoot = () => path.resolve(config.STUDIO_MEDIA_DIR);

  const pickScriptProvider = (): AIProvider | null => {
    const anthropic = providers.get('anthropic');
    if (anthropic?.isConfigured()) return anthropic;
    const openai = providers.get('openai');
    return openai?.isConfigured() ? openai : null;
  };

  app.post('/posts/:id/comercial', editGuard, async (req, reply) => {
    const { id } = z.object({ id: z.string().uuid() }).parse(req.params);
    const b = z.object({ version: z.number().int(), instructions: z.string().trim().max(500).default('') }).parse(req.body);
    const post = (await db.query(
      `SELECT p.id, p.version, p.topic, p.status, c.body FROM marketing_posts p
         LEFT JOIN content_items c ON c.id = p.content_item_id WHERE p.id = $1`, [id])).rows[0];
    if (!post) return reply.code(404).send({ error: 'Post não encontrado.' });
    if (post.version !== b.version) return reply.code(409).send({ error: 'Outra pessoa alterou este post. Recarregue a página.' });
    if (['published', 'cancelled'].includes(post.status)) return reply.code(409).send({ error: 'Este post já foi publicado ou cancelado.' });
    if (!post.body) return reply.code(409).send({ error: 'Vincule um texto aprovado ao post antes de gerar o comercial.' });
    const current = jobs.get(id);
    if (current?.state === 'running') return reply.code(409).send({ error: 'Já existe um comercial sendo gerado para este post.' });

    const script = overrides?.script ?? pickScriptProvider();
    if (!script) return reply.code(409).send({ error: 'Nenhuma IA de texto configurada (Anthropic ou OpenAI) para escrever o roteiro.' });
    const deps: CommercialDeps = {
      script,
      image: overrides?.image ?? openaiImageGenerator(config.OPENAI_API_KEY, config.OPENAI_IMAGE_MODEL, '1024x1536'),
      speech: overrides?.speech ?? openaiSpeechSynthesizer(config.OPENAI_API_KEY, config.OPENAI_TTS_MODEL, config.OPENAI_TTS_VOICE),
    };

    jobs.set(id, { state: 'running', message: null, startedAt: Date.now() });
    const me = req.currentUser!;
    void (async () => {
      try {
        const out = await generateCommercial({
          deps, mediaRoot: mediaRoot(), postId: id, topic: post.topic, body: post.body,
          instructions: b.instructions, ffmpeg: config.FFMPEG_PATH,
        });
        await db.query(
          `UPDATE marketing_posts SET video_path = $2, video_approved_at = NULL, video_approved_by = NULL,
                  version = version + 1, updated_by = $3, updated_at = now()
            WHERE id = $1`, [id, out.videoRel, me.id]);
        await audit(db, { userId: me.id, action: 'marketing.comercial_generated', entity: 'marketing_post', entityId: id,
          ip: req.ip, details: { durationMs: out.durationMs, scenes: out.scenes.length } });
        jobs.set(id, { state: 'ready', message: null, startedAt: Date.now() });
      } catch (err) {
        const message = (err as Error).message?.slice(0, 400) || 'Falha ao gerar o comercial.';
        req.log.warn({ err: message }, 'falha ao gerar comercial');
        jobs.set(id, { state: 'error', message, startedAt: Date.now() });
      }
    })();
    return reply.code(202).send({ state: 'running' });
  });

  app.get('/posts/:id/comercial/status', viewGuard, async (req) => {
    const { id } = z.object({ id: z.string().uuid() }).parse(req.params);
    const job = jobs.get(id) ?? null;
    return { state: job?.state ?? 'idle', message: job?.message ?? null };
  });
};
