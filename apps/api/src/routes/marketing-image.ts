/** Imagem por IA para o post do calendário: gera, mostra, e só depois de aprovada fica pronta para o Buffer. */
import { mkdir, writeFile, readFile } from 'node:fs/promises';
import path from 'node:path';
import type { FastifyPluginAsync } from 'fastify';
import { z } from 'zod';
import type { AppDeps } from '../server.js';
import { audit } from '../lib/audit.js';
import { buildImagePrompt, openaiImageGenerator, ImageError, type ImageGenerator } from '../integrations/image.js';

/** Permite trocar o gerador nos testes, sem chamar a OpenAI de verdade. */
let generatorOverride: ImageGenerator | null = null;
export function setImageGeneratorForTests(g: ImageGenerator | null) { generatorOverride = g; }

const txt = (max: number) => z.string().trim().max(max);

export const marketingImageRoutes = ({ db, config }: AppDeps): FastifyPluginAsync => async (app) => {
  const viewGuard = { preHandler: app.authenticate };
  const editGuard = { preHandler: app.requirePermission('marketing.edit') };
  const mediaRoot = () => path.resolve(config.STUDIO_MEDIA_DIR);

  const loadPost = async (id: string) => (await db.query(
    `SELECT p.id, p.version, p.topic, p.image_path, p.image_approved_at, c.body
       FROM marketing_posts p LEFT JOIN content_items c ON c.id = p.content_item_id WHERE p.id = $1`, [id])).rows[0];

  app.post('/posts/:id/generate-image', editGuard, async (req, reply) => {
    const { id } = z.object({ id: z.string().uuid() }).parse(req.params);
    const b = z.object({ version: z.number().int(), instructions: txt(500).default('') }).parse(req.body);
    const post = await loadPost(id);
    if (!post) return reply.code(404).send({ error: 'Post não encontrado.' });
    if (post.version !== b.version) return reply.code(409).send({ error: 'Outra pessoa alterou este post. Recarregue a página.' });

    const generate = generatorOverride ?? openaiImageGenerator(config.OPENAI_API_KEY, config.OPENAI_IMAGE_MODEL);
    const prompt = buildImagePrompt({ topic: post.topic, body: post.body ?? '', instructions: b.instructions });
    let png: Buffer;
    try {
      png = await generate(prompt);
    } catch (err) {
      // Mostra o motivo que a OpenAI devolveu (status e mensagem), sem chave nem dados internos.
      const e = err as { status?: number; message?: string; error?: { message?: string } };
      const reason = err instanceof ImageError ? err.message
        : e.status ? `A OpenAI recusou o pedido (código ${e.status}): ${e.error?.message ?? e.message ?? 'sem detalhes'}`
        : 'Não foi possível gerar a imagem agora. Tente de novo em instantes.';
      req.log.warn({ err: { status: e.status, message: e.message } }, 'falha ao gerar imagem');
      return reply.code(502).send({ error: reason.slice(0, 400) });
    }

    const rel = path.posix.join('marketing', id, `${Date.now()}.png`);
    const dir = path.join(mediaRoot(), 'marketing', id);
    await mkdir(dir, { recursive: true });
    await writeFile(path.join(mediaRoot(), rel), png);

    const me = req.currentUser!;
    const { rows } = await db.query(
      `UPDATE marketing_posts SET image_path = $2, image_prompt = $3, image_provider = 'openai',
              image_approved_at = NULL, image_approved_by = NULL,
              version = version + 1, updated_by = $4, updated_at = now()
        WHERE id = $1 RETURNING id, version, image_path, image_approved_at`, [id, rel, prompt, me.id]);
    await audit(db, { userId: me.id, action: 'marketing.image_generated', entity: 'marketing_post', entityId: id, ip: req.ip,
      details: { model: config.OPENAI_IMAGE_MODEL, file: rel } });
    return { post: rows[0] };
  });

  app.get('/posts/:id/image', viewGuard, async (req, reply) => {
    const { id } = z.object({ id: z.string().uuid() }).parse(req.params);
    const post = await loadPost(id);
    if (!post?.image_path) return reply.code(404).send({ error: 'Este post ainda não tem imagem.' });
    const file = path.resolve(mediaRoot(), post.image_path);
    if (!file.startsWith(mediaRoot() + path.sep)) return reply.code(400).send({ error: 'Caminho inválido.' });
    reply.header('Cache-Control', 'private, no-store');
    return reply.type('image/png').send(await readFile(file));
  });

  app.post('/posts/:id/image/approve', editGuard, async (req, reply) => {
    const { id } = z.object({ id: z.string().uuid() }).parse(req.params);
    const b = z.object({ version: z.number().int() }).parse(req.body);
    const post = await loadPost(id);
    if (!post) return reply.code(404).send({ error: 'Post não encontrado.' });
    if (!post.image_path) return reply.code(409).send({ error: 'Gere uma imagem antes de aprovar.' });
    if (post.version !== b.version) return reply.code(409).send({ error: 'Outra pessoa alterou este post. Recarregue a página.' });
    const me = req.currentUser!;
    const { rows } = await db.query(
      `UPDATE marketing_posts SET image_approved_at = now(), image_approved_by = $2,
              version = version + 1, updated_by = $2, updated_at = now()
        WHERE id = $1 RETURNING id, version, image_path, image_approved_at`, [id, me.id]);
    await audit(db, { userId: me.id, action: 'marketing.image_approved', entity: 'marketing_post', entityId: id, ip: req.ip, details: {} });
    return { post: rows[0] };
  });
};

/** Carrossel: cada linha do pedido vira um slide. A geração roda em segundo plano; a tela consulta o andamento. */
export const marketingCarouselRoutes = ({ db, config }: AppDeps): FastifyPluginAsync => async (app) => {
  const viewGuard = { preHandler: app.authenticate };
  const editGuard = { preHandler: app.requirePermission('marketing.edit') };
  const mediaRoot = () => path.resolve(config.STUDIO_MEDIA_DIR);
  const STYLE = 'Mesmo estilo visual em todos os slides: ilustração limpa e profissional, cores suaves, sem texto escrito na imagem, sem logotipos, sem pessoas identificáveis.';

  const loadPost = async (id: string) => (await db.query(
    `SELECT p.id, p.version, p.topic, p.carousel_approved_at, c.body
       FROM marketing_posts p LEFT JOIN content_items c ON c.id = p.content_item_id WHERE p.id = $1`, [id])).rows[0];

  /** Gera os slides um a um. Erros ficam registrados no slide, sem derrubar o restante. */
  async function runSlides(postId: string, topic: string, body: string, slides: { id: string; position: number; brief: string }[]) {
    const generate = generatorOverride ?? openaiImageGenerator(config.OPENAI_API_KEY, config.OPENAI_IMAGE_MODEL);
    const total = slides.length;
    const context = body.replace(/\s+/g, ' ').trim().slice(0, 500);
    for (const slide of slides) {
      try {
        const prompt = [
          'Slide de carrossel de Instagram de uma clínica veterinária.',
          `Tema geral: ${topic}.`,
          context ? `Contexto do texto aprovado: ${context}` : '',
          `Slide ${slide.position} de ${total}: ${slide.brief}`,
          STYLE,
        ].filter(Boolean).join('\n');
        const png = await generate(prompt);
        const rel = path.posix.join('marketing', postId, 'carrossel', `${slide.position}-${Date.now()}.png`);
        await mkdir(path.join(mediaRoot(), 'marketing', postId, 'carrossel'), { recursive: true });
        await writeFile(path.join(mediaRoot(), rel), png);
        await db.query(`UPDATE marketing_post_slides SET status = 'ready', file_path = $2, error_message = NULL WHERE id = $1`, [slide.id, rel]);
      } catch (err) {
        const e = err as { status?: number; message?: string; error?: { message?: string } };
        const reason = err instanceof ImageError ? err.message
          : e.status ? `A OpenAI recusou o pedido (código ${e.status}): ${e.error?.message ?? e.message ?? 'sem detalhes'}`
          : 'Falha ao gerar este slide.';
        await db.query(`UPDATE marketing_post_slides SET status = 'error', error_message = $2 WHERE id = $1`, [slide.id, reason.slice(0, 400)]);
      }
    }
  }

  app.post('/posts/:id/carousel', editGuard, async (req, reply) => {
    const { id } = z.object({ id: z.string().uuid() }).parse(req.params);
    const b = z.object({
      version: z.number().int(),
      slides: z.array(z.string().trim().min(3).max(400)).min(2).max(10),
    }).parse(req.body);
    const post = await loadPost(id);
    if (!post) return reply.code(404).send({ error: 'Post não encontrado.' });
    if (post.version !== b.version) return reply.code(409).send({ error: 'Outra pessoa alterou este post. Recarregue a página.' });

    // Refazer o carrossel substitui os slides anteriores (os arquivos antigos continuam guardados).
    await db.query('DELETE FROM marketing_post_slides WHERE post_id = $1', [id]);
    const rows: { id: string; position: number; brief: string }[] = [];
    for (let i = 0; i < b.slides.length; i++) {
      const r = await db.query(
        `INSERT INTO marketing_post_slides (post_id, position, brief) VALUES ($1, $2, $3) RETURNING id, position, brief`,
        [id, i + 1, b.slides[i]]);
      rows.push(r.rows[0]);
    }
    const me = req.currentUser!;
    await db.query(`UPDATE marketing_posts SET carousel_approved_at = NULL, carousel_approved_by = NULL,
                      version = version + 1, updated_by = $2, updated_at = now() WHERE id = $1`, [id, me.id]);
    await audit(db, { userId: me.id, action: 'marketing.carousel_requested', entity: 'marketing_post', entityId: id, ip: req.ip, details: { slides: rows.length } });

    // Segundo plano: a resposta volta já, e a tela acompanha o andamento.
    void runSlides(id, post.topic, post.body ?? '', rows).catch((err) => req.log.error({ err }, 'carrossel interrompido'));
    return reply.code(202).send({ slides: rows.length });
  });

  app.get('/posts/:id/carousel', viewGuard, async (req) => {
    const { id } = z.object({ id: z.string().uuid() }).parse(req.params);
    const { rows } = await db.query(
      `SELECT id, position, brief, status, error_message, file_path FROM marketing_post_slides WHERE post_id = $1 ORDER BY position`, [id]);
    const post = await loadPost(id);
    return {
      approved_at: post?.carousel_approved_at ?? null,
      slides: rows.map((r) => ({
        id: r.id, position: r.position, brief: r.brief, status: r.status, error: r.error_message,
        url: r.status === 'ready' ? `/api/marketing/posts/${id}/carousel/${r.id}/image?v=${r.file_path}` : null,
      })),
    };
  });

  app.get('/posts/:id/carousel/:slideId/image', viewGuard, async (req, reply) => {
    const { id, slideId } = z.object({ id: z.string().uuid(), slideId: z.string().uuid() }).parse(req.params);
    const { rows } = await db.query<{ file_path: string | null }>(
      `SELECT file_path FROM marketing_post_slides WHERE id = $1 AND post_id = $2 AND status = 'ready'`, [slideId, id]);
    if (!rows[0]?.file_path) return reply.code(404).send({ error: 'Slide ainda não gerado.' });
    const file = path.resolve(mediaRoot(), rows[0].file_path);
    if (!file.startsWith(mediaRoot() + path.sep)) return reply.code(400).send({ error: 'Caminho inválido.' });
    reply.header('Cache-Control', 'private, no-store');
    return reply.type('image/png').send(await readFile(file));
  });

  app.post('/posts/:id/carousel/approve', editGuard, async (req, reply) => {
    const { id } = z.object({ id: z.string().uuid() }).parse(req.params);
    const b = z.object({ version: z.number().int() }).parse(req.body);
    const post = await loadPost(id);
    if (!post) return reply.code(404).send({ error: 'Post não encontrado.' });
    if (post.version !== b.version) return reply.code(409).send({ error: 'Outra pessoa alterou este post. Recarregue a página.' });
    const { rows } = await db.query<{ status: string }>(`SELECT status FROM marketing_post_slides WHERE post_id = $1`, [id]);
    if (!rows.length) return reply.code(409).send({ error: 'Gere o carrossel antes de aprovar.' });
    if (rows.some((s) => s.status !== 'ready')) return reply.code(409).send({ error: 'Aguarde todos os slides ficarem prontos (e corrija os que falharam).' });
    const me = req.currentUser!;
    await db.query(`UPDATE marketing_posts SET carousel_approved_at = now(), carousel_approved_by = $2,
                      version = version + 1, updated_by = $2, updated_at = now() WHERE id = $1`, [id, me.id]);
    await audit(db, { userId: me.id, action: 'marketing.carousel_approved', entity: 'marketing_post', entityId: id, ip: req.ip, details: { slides: rows.length } });
    return { ok: true };
  });
};

const MAX_VIDEO_BYTES = 60 * 1024 * 1024;

/** Vídeo do post: upload de MP4, prévia e aprovação. Nada é enviado ao Buffer sem aprovação. */
export const marketingVideoRoutes = ({ db, config }: AppDeps): FastifyPluginAsync => async (app) => {
  const viewGuard = { preHandler: app.authenticate };
  const editGuard = { preHandler: app.requirePermission('marketing.edit') };
  const mediaRoot = () => path.resolve(config.STUDIO_MEDIA_DIR);

  // Corpo bruto só nesta rota (MP4), com limite de tamanho.
  app.addContentTypeParser('video/mp4', { parseAs: 'buffer', bodyLimit: MAX_VIDEO_BYTES }, (_req, body, done) => done(null, body));

  const loadPost = async (id: string) => (await db.query(
    `SELECT id, version, video_path, video_approved_at FROM marketing_posts WHERE id = $1`, [id])).rows[0];

  app.post('/posts/:id/video', { ...editGuard, bodyLimit: MAX_VIDEO_BYTES }, async (req, reply) => {
    const { id } = z.object({ id: z.string().uuid() }).parse(req.params);
    const { version } = z.object({ version: z.coerce.number().int() }).parse(req.query);
    const post = await loadPost(id);
    if (!post) return reply.code(404).send({ error: 'Post não encontrado.' });
    if (post.version !== version) return reply.code(409).send({ error: 'Outra pessoa alterou este post. Recarregue a página.' });
    const data = req.body as Buffer;
    // Confere que é mesmo um MP4 (a caixa "ftyp" fica logo no início do arquivo).
    if (!Buffer.isBuffer(data) || data.length < 12 || data.subarray(4, 8).toString('ascii') !== 'ftyp') {
      return reply.code(400).send({ error: 'O arquivo não é um vídeo MP4 válido.' });
    }
    const rel = path.posix.join('marketing', id, `video-${Date.now()}.mp4`);
    await mkdir(path.join(mediaRoot(), 'marketing', id), { recursive: true });
    await writeFile(path.join(mediaRoot(), rel), data);
    const me = req.currentUser!;
    const { rows } = await db.query(
      `UPDATE marketing_posts SET video_path = $2, video_approved_at = NULL, video_approved_by = NULL,
              version = version + 1, updated_by = $3, updated_at = now()
        WHERE id = $1 RETURNING id, version, video_path, video_approved_at`, [id, rel, me.id]);
    await audit(db, { userId: me.id, action: 'marketing.video_uploaded', entity: 'marketing_post', entityId: id, ip: req.ip,
      details: { bytes: data.length } });
    return { post: rows[0] };
  });

  app.get('/posts/:id/video', viewGuard, async (req, reply) => {
    const { id } = z.object({ id: z.string().uuid() }).parse(req.params);
    const post = await loadPost(id);
    if (!post?.video_path) return reply.code(404).send({ error: 'Este post ainda não tem vídeo.' });
    const file = path.resolve(mediaRoot(), post.video_path);
    if (!file.startsWith(mediaRoot() + path.sep)) return reply.code(400).send({ error: 'Caminho inválido.' });
    reply.header('Cache-Control', 'private, no-store');
    return reply.type('video/mp4').send(await readFile(file));
  });

  app.post('/posts/:id/video/approve', editGuard, async (req, reply) => {
    const { id } = z.object({ id: z.string().uuid() }).parse(req.params);
    const b = z.object({ version: z.number().int() }).parse(req.body);
    const post = await loadPost(id);
    if (!post) return reply.code(404).send({ error: 'Post não encontrado.' });
    if (!post.video_path) return reply.code(409).send({ error: 'Envie um vídeo antes de aprovar.' });
    if (post.version !== b.version) return reply.code(409).send({ error: 'Outra pessoa alterou este post. Recarregue a página.' });
    const me = req.currentUser!;
    const { rows } = await db.query(
      `UPDATE marketing_posts SET video_approved_at = now(), video_approved_by = $2,
              version = version + 1, updated_by = $2, updated_at = now()
        WHERE id = $1 RETURNING id, version, video_path, video_approved_at`, [id, me.id]);
    await audit(db, { userId: me.id, action: 'marketing.video_approved', entity: 'marketing_post', entityId: id, ip: req.ip, details: {} });
    return { post: rows[0] };
  });
};
