/**
 * InstitutoVet AI Studio — semana 1: professores e autorizações, aulas, agente central (etapas 1 a 6),
 * edição do roteiro em versões e aprovação do professor.
 */
import type { FastifyPluginAsync } from 'fastify';
import { z } from 'zod';
import type { AppDeps } from '../server.js';
import type { Db } from '../lib/db.js';
import { audit } from '../lib/audit.js';
import { isoDate } from '../lib/dates.js';
import { canResearch } from '../ai/research.js';
import { AI_STEPS, DEFAULT_CHOICES, STEPS, StudioRunner } from '../studio/agent.js';
import { checkScript } from '../studio/checks.js';
import { scriptSchema } from '../studio/script.js';
import { teacherSourceCodes } from '../studio/prompts.js';
import { createSceneDrafts } from '../studio/scenes.js';
import { readFile, stat, copyFile, mkdir, readdir, statfs, writeFile, rm } from 'node:fs/promises';
import { createReadStream } from 'node:fs';
import path from 'node:path';
import { saveSceneAudio, synthesizeGemini } from '../studio/tts.js';
import { latexToText, renderSceneSvg, saveSceneSvg } from '../studio/visuals.js';
import { renderLessonVideo } from '../studio/render.js';
import { createHeyGenAvatarVideo, getHeyGenAvatarVideo } from '../studio/heygen.js';
import { downloadHeyGenMedia, renderHybridLessonVideo } from '../studio/hybrid.js';
import { budgetExceeded, estimateTtsCost, scanDirectory, sha256File } from '../studio/operations.js';
import { createStudioMediaBackup, restoreStudioMediaBackup, verifyStudioMediaBackup } from '../studio/media-backup.js';
import { renderWhiteboardLessonVideo, sanitizeWhiteboardSvg } from '../studio/whiteboard.js';
import { normalizeHeyGenStatus } from '../studio/heygen.js';
import { LessonBusyError, lessonTask, withLessonLock } from '../studio/jobs.js';
import { sendMediaFile } from '../lib/media.js';

const MODALITIES = ['avatar', 'whiteboard', 'ilustrada', 'hibrida'] as const;
const txt = (max: number) => z.string().trim().max(max, `Texto longo demais (máximo ${max} caracteres).`);
const uuid = z.object({ id: z.string().uuid() });

const teacherFields = z.object({
  name: z.string().trim().min(3, 'Informe o nome completo.').max(200),
  specialty: txt(200).default(''),
  bio: txt(3000).default(''),
  language: txt(20).default('pt-BR'),
  voice_provider: z.enum(['gemini', 'elevenlabs', 'heygen']).default('gemini'),
  voice_id: txt(200).default(''),
  heygen_avatar_id: txt(200).default(''),
  heygen_voice_id: txt(200).default(''),
  active: z.boolean().default(true),
  course_ids: z.array(z.string().uuid()).max(50).default([]),
});

const lessonFields = z.object({
  topic: z.string().trim().min(5, 'Informe o tema da aula.').max(300),
  course_name: txt(300).default(''),
  catalog_item_id: z.string().uuid().nullable().default(null),
  discipline: txt(200).default(''),
  teacher_id: z.string().uuid().nullable().default(null),
  objectives: txt(3000).default(''),
  duration_min: z.number().int().min(1, 'Duração mínima: 1 minuto.').max(90, 'Duração máxima: 90 minutos.'),
  modality: z.enum(MODALITIES),
  language: txt(20).default('pt-BR'),
  voice: txt(100).default('gemini'),
  resolution: z.enum(['1080p']).default('1080p'),
  references_text: txt(20000).default(''),
  materials_text: txt(60000).default(''),
  ai_choices: z.object(Object.fromEntries(AI_STEPS.map((s) => [s, z.string()]))).partial().default({}),
});

/** Custo em IA de uma aula: soma dos tokens dos pedidos de todas as etapas, com os preços cadastrados nos Relatórios. */
async function lessonCost(db: Db, lessonId: string) {
  const { rows } = await db.query(
    `SELECT r.provider, r.model, sum(COALESCE(r.input_tokens, 0))::bigint AS inp, sum(COALESCE(r.output_tokens, 0))::bigint AS outp,
            p.input_usd_per_mtok AS pi, p.output_usd_per_mtok AS po
       FROM ai_responses r LEFT JOIN ai_model_prices p ON p.model = r.model
      WHERE r.request_id IN (SELECT unnest(ai_request_ids) FROM studio_steps WHERE lesson_id = $1)
      GROUP BY r.provider, r.model, p.input_usd_per_mtok, p.output_usd_per_mtok`, [lessonId]);
  let usd = 0; let unpriced = false;
  const byModel = rows.map((r) => {
    const priced = r.pi !== null && r.po !== null;
    const cost = priced ? (Number(r.inp) * Number(r.pi) + Number(r.outp) * Number(r.po)) / 1_000_000 : null;
    if (cost === null) unpriced = true; else usd += cost;
    return { provider: r.provider, model: r.model, inputTokens: Number(r.inp), outputTokens: Number(r.outp), costUsd: cost };
  });
  const external = await db.query('SELECT provider,service,amount_usd::float8 AS amount_usd,reference FROM studio_external_costs WHERE lesson_id=$1 ORDER BY incurred_at DESC', [lessonId]);
  const externalUsd = external.rows.reduce((sum, row) => sum + Number(row.amount_usd), 0);
  return { aiUsd: Math.round(usd * 10000) / 10000, externalUsd: Math.round(externalUsd * 10000) / 10000, unpriced, byModel, external: external.rows };
}

/** Fórmula do roteiro (LaTeX) também em texto legível, igual à que aparece no slide. */
const withFormulaText = <T extends { formula?: string | null }>(row: T) => ({ ...row, formula_text: row.formula ? latexToText(row.formula) : '' });

/** Etapas que não fazem parte de uma modalidade aparecem como "não se aplica" em vez de "a fazer". */
export function stepApplies(step: number, modality: string): boolean {
  if (step === 8) return modality === 'ilustrada' || modality === 'whiteboard'; // narração Gemini
  if (step === 9) return modality !== 'avatar'; // slides ou desenhos
  if (step === 10) return modality === 'avatar' || modality === 'hibrida'; // professor-avatar
  if (step === 13) return modality !== 'avatar'; // legenda gerada pelo sistema
  return true;
}

async function activeConsent(db: Db, teacherId: string) {
  const { rows } = await db.query(`SELECT * FROM studio_consents WHERE teacher_id = $1 AND scope = 'imagem_voz' AND revoked_at IS NULL ORDER BY signed_on DESC LIMIT 1`, [teacherId]);
  return rows[0] ?? null;
}

export const studioRoutes = (deps: AppDeps): FastifyPluginAsync => async (app) => {
  const { db, providers, config } = deps;
  const runner = deps.studio ?? new StudioRunner(db, providers, (m) => app.log.warn(m));
  await runner.recoverInterrupted();
  app.addHook('onClose', async () => { await runner.idle(); });
  const produce = { preHandler: app.requirePermission('studio.produce') };
  const teachersPerm = { preHandler: app.requirePermission('studio.teachers') };

  app.get('/options', produce, async () => {
    const [teachers, catalog] = await Promise.all([
      db.query(`SELECT id, name, specialty FROM studio_teachers WHERE active ORDER BY name`),
      db.query(`SELECT id, title, kind FROM catalog_items ORDER BY title`),
    ]);
    return {
      steps: STEPS, aiSteps: AI_STEPS, defaultChoices: DEFAULT_CHOICES, modalities: MODALITIES, durations: [5, 10, 15, 20, 30],
      providers: [...providers.values()].map((p) => ({ id: p.id, label: p.label, configured: p.isConfigured(), canResearch: canResearch(p) })),
      teachers: teachers.rows, catalog: catalog.rows,
    };
  });

  // ---------------- Professores ----------------
  app.get('/teachers', produce, async () => {
    const { rows } = await db.query(
      `SELECT t.*, (SELECT count(*)::int FROM studio_lessons l WHERE l.teacher_id = t.id) AS lessons,
              EXISTS (SELECT 1 FROM studio_consents c WHERE c.teacher_id = t.id AND c.scope = 'imagem_voz' AND c.revoked_at IS NULL) AS has_consent
         FROM studio_teachers t ORDER BY t.active DESC, t.name`);
    return { teachers: rows };
  });

  app.get('/teachers/:id', produce, async (req, reply) => {
    const { id } = uuid.parse(req.params);
    const t = await db.query('SELECT * FROM studio_teachers WHERE id = $1', [id]);
    if (!t.rows[0]) return reply.code(404).send({ error: 'Professor não encontrado.' });
    const [consents, courses, lessons] = await Promise.all([
      db.query(`SELECT c.*, u.name AS recorded_by_name FROM studio_consents c LEFT JOIN users u ON u.id = c.recorded_by WHERE c.teacher_id = $1 ORDER BY c.signed_on DESC, c.created_at DESC`, [id]),
      db.query(`SELECT c.id, c.title, c.kind FROM studio_teacher_courses tc JOIN catalog_items c ON c.id = tc.catalog_item_id WHERE tc.teacher_id = $1 ORDER BY c.title`, [id]),
      db.query(`SELECT id, topic, status, modality, duration_min, created_at FROM studio_lessons WHERE teacher_id = $1 ORDER BY created_at DESC LIMIT 100`, [id]),
    ]);
    return { teacher: t.rows[0], consents: consents.rows, courses: courses.rows, lessons: lessons.rows };
  });

  async function saveCourses(teacherId: string, ids: string[]) {
    await db.query('DELETE FROM studio_teacher_courses WHERE teacher_id = $1', [teacherId]);
    for (const c of ids) await db.query('INSERT INTO studio_teacher_courses VALUES ($1, $2) ON CONFLICT DO NOTHING', [teacherId, c]);
  }

  app.post('/teachers', teachersPerm, async (req, reply) => {
    const b = teacherFields.parse(req.body);
    if (b.heygen_avatar_id || b.heygen_voice_id || b.voice_provider !== 'gemini') {
      return reply.code(409).send({ error: 'Avatar e voz personalizada só podem ser cadastrados depois de registrar a autorização de imagem e voz do professor.' });
    }
    const me = req.currentUser!;
    const { rows } = await db.query(
      `INSERT INTO studio_teachers (name, specialty, bio, language, active, created_by) VALUES ($1, $2, $3, $4, $5, $6) RETURNING *`,
      [b.name, b.specialty, b.bio, b.language, b.active, me.id]);
    await saveCourses(rows[0].id, b.course_ids);
    await audit(db, { userId: me.id, action: 'studio.teacher_created', entity: 'studio_teachers', entityId: rows[0].id, ip: req.ip });
    return reply.code(201).send({ teacher: rows[0] });
  });

  app.patch('/teachers/:id', teachersPerm, async (req, reply) => {
    const { id } = uuid.parse(req.params);
    const body = (req.body ?? {}) as Record<string, unknown>;
    const { version } = z.object({ version: z.number().int() }).parse(body);
    const b = teacherFields.partial().parse(body);
    const cur = (await db.query('SELECT * FROM studio_teachers WHERE id = $1', [id])).rows[0];
    if (!cur) return reply.code(404).send({ error: 'Professor não encontrado.' });
    if (cur.version !== version) return reply.code(409).send({ error: 'Outra pessoa alterou este cadastro. Recarregue a página.' });
    const wantsLikeness = (b.heygen_avatar_id && b.heygen_avatar_id !== cur.heygen_avatar_id) || (b.heygen_voice_id && b.heygen_voice_id !== cur.heygen_voice_id)
      || (b.voice_provider && b.voice_provider !== 'gemini' && b.voice_provider !== cur.voice_provider) || (b.voice_id && b.voice_id !== cur.voice_id);
    if (wantsLikeness && !(await activeConsent(db, id))) {
      return reply.code(409).send({ error: 'Registre antes a autorização de uso de imagem e voz deste professor.' });
    }
    const cols = ['name', 'specialty', 'bio', 'language', 'voice_provider', 'voice_id', 'heygen_avatar_id', 'heygen_voice_id', 'active'] as const;
    const sets: string[] = []; const params: unknown[] = [];
    for (const k of cols) if (k in body && b[k] !== undefined) { params.push(b[k]); sets.push(`${k} = $${params.length}`); }
    if (sets.length) {
      params.push(id);
      await db.query(`UPDATE studio_teachers SET ${sets.join(', ')}, version = version + 1, updated_at = now() WHERE id = $${params.length}`, params);
    }
    if ('course_ids' in body && b.course_ids) await saveCourses(id, b.course_ids);
    await audit(db, { userId: req.currentUser!.id, action: 'studio.teacher_updated', entity: 'studio_teachers', entityId: id, ip: req.ip, details: { fields: Object.keys(b) } });
    return { teacher: (await db.query('SELECT * FROM studio_teachers WHERE id = $1', [id])).rows[0] };
  });

  app.post('/teachers/:id/consents', teachersPerm, async (req, reply) => {
    const { id } = uuid.parse(req.params);
    const b = z.object({
      scope: z.enum(['imagem_voz', 'voz']).default('imagem_voz'),
      document_ref: z.string().trim().min(5, 'Informe onde está o termo assinado (ex.: "termo assinado, arquivo RH/2026").').max(500),
      signed_on: isoDate,
    }).parse(req.body);
    const t = await db.query('SELECT 1 FROM studio_teachers WHERE id = $1', [id]);
    if (!t.rowCount) return reply.code(404).send({ error: 'Professor não encontrado.' });
    const { rows } = await db.query(
      `INSERT INTO studio_consents (teacher_id, scope, document_ref, signed_on, recorded_by) VALUES ($1, $2, $3, $4, $5) RETURNING *`,
      [id, b.scope, b.document_ref, b.signed_on, req.currentUser!.id]);
    await audit(db, { userId: req.currentUser!.id, action: 'studio.consent_recorded', entity: 'studio_teachers', entityId: id, ip: req.ip, details: { scope: b.scope, signed_on: b.signed_on } });
    return reply.code(201).send({ consent: rows[0] });
  });

  app.post('/consents/:id/revoke', teachersPerm, async (req, reply) => {
    const { id } = uuid.parse(req.params);
    const { note } = z.object({ note: z.string().trim().min(3, 'Informe o motivo ou a data do pedido.').max(500) }).parse(req.body);
    const { rows } = await db.query(`UPDATE studio_consents SET revoked_at = now(), revoked_note = $2 WHERE id = $1 AND revoked_at IS NULL RETURNING teacher_id`, [id, note]);
    if (!rows[0]) return reply.code(404).send({ error: 'Autorização não encontrada ou já revogada.' });
    // Sem autorização vigente, avatar e voz personalizada deixam de ser usados.
    if (!(await activeConsent(db, rows[0].teacher_id))) {
      await db.query(`UPDATE studio_teachers SET heygen_avatar_id = '', heygen_voice_id = '', voice_provider = 'gemini', voice_id = '', version = version + 1, updated_at = now() WHERE id = $1`, [rows[0].teacher_id]);
    }
    await audit(db, { userId: req.currentUser!.id, action: 'studio.consent_revoked', entity: 'studio_teachers', entityId: rows[0].teacher_id, ip: req.ip });
    return { ok: true };
  });

  // ---------------- Aulas ----------------
  app.get('/lessons', produce, async () => {
    const { rows } = await db.query(
      `SELECT l.id, l.topic, l.course_name, l.modality, l.duration_min, l.status, l.error, l.created_at, l.updated_at, t.name AS teacher_name,
              (SELECT max(step) FROM studio_steps s WHERE s.lesson_id = l.id AND s.status IN ('concluida', 'aguardando')) AS last_step
         FROM studio_lessons l LEFT JOIN studio_teachers t ON t.id = l.teacher_id ORDER BY l.created_at DESC LIMIT 200`);
    return { lessons: rows };
  });

  app.post('/lessons', produce, async (req, reply) => {
    const b = lessonFields.parse(req.body);
    const { start } = z.object({ start: z.boolean().default(true) }).parse(req.body);
    const choices = { ...DEFAULT_CHOICES, ...b.ai_choices };
    for (const [step, id] of Object.entries(choices)) if (!providers.has(id)) return reply.code(400).send({ error: `IA desconhecida para ${step}: ${id}.` });
    const me = req.currentUser!;
    const { rows } = await db.query(
      `INSERT INTO studio_lessons (topic, course_name, catalog_item_id, discipline, teacher_id, objectives, duration_min, modality, language, voice, resolution,
                                   references_text, materials_text, ai_choices, created_by)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15) RETURNING *`,
      [b.topic, b.course_name, b.catalog_item_id, b.discipline, b.teacher_id, b.objectives, b.duration_min, b.modality, b.language, b.voice, b.resolution,
        b.references_text, b.materials_text, JSON.stringify(choices), me.id]);
    await audit(db, { userId: me.id, action: 'studio.lesson_created', entity: 'studio_lessons', entityId: rows[0].id, ip: req.ip, details: { modality: b.modality, duration: b.duration_min } });
    if (start) runner.start(rows[0].id, me.id);
    return reply.code(201).send({ lesson: rows[0] });
  });

  async function loadLesson(id: string) {
    const { rows } = await db.query(
      `SELECT l.*, t.name AS teacher_name, t.specialty AS teacher_specialty FROM studio_lessons l LEFT JOIN studio_teachers t ON t.id = l.teacher_id WHERE l.id = $1`, [id]);
    return rows[0] ?? null;
  }

  app.get('/lessons/:id', produce, async (req, reply) => {
    const { id } = uuid.parse(req.params);
    const lesson = await loadLesson(id);
    if (!lesson) return reply.code(404).send({ error: 'Aula não encontrada.' });
    const [steps, scripts, latest] = await Promise.all([
      db.query(`SELECT step, status, provider, error, started_at, finished_at, ai_request_ids, output FROM studio_steps WHERE lesson_id = $1 ORDER BY step`, [id]),
      db.query(`SELECT s.id, s.version, s.origin, s.created_at, s.approved_at, s.approval_note, u.name AS created_by_name, a.name AS approved_by_name,
                       (s.checks->'blocking') AS blocking
                  FROM studio_scripts s LEFT JOIN users u ON u.id = s.created_by LEFT JOIN users a ON a.id = s.approved_by
                 WHERE s.lesson_id = $1 ORDER BY s.version DESC`, [id]),
      db.query(`SELECT * FROM studio_scripts WHERE lesson_id = $1 ORDER BY version DESC LIMIT 1`, [id]),
    ]);
    const out = (n: number) => steps.rows.find((s) => s.step === n && s.status === 'concluida')?.output ?? null;
    return {
      lesson, running: runner.isRunning(id), task: lessonTask(id),
      steps: STEPS.map((s) => {
        const r = steps.rows.find((x) => x.step === s.step);
        const applies = stepApplies(s.step, lesson.modality);
        return { ...s, status: r?.status ?? (!applies ? 'nao_se_aplica' : s.active ? 'pendente' : 'em_construcao'), provider: r?.provider ?? null, error: r?.error ?? null, startedAt: r?.started_at ?? null, finishedAt: r?.finished_at ?? null };
      }),
      research: out(2), plan: out(3), review: out(5),
      scripts: scripts.rows, script: latest.rows[0] ?? null,
      cost: await lessonCost(db, id),
    };
  });

  app.patch('/lessons/:id', produce, async (req, reply) => {
    const { id } = uuid.parse(req.params);
    const body = (req.body ?? {}) as Record<string, unknown>;
    const b = lessonFields.partial().parse(body);
    const cur = await loadLesson(id);
    if (!cur) return reply.code(404).send({ error: 'Aula não encontrada.' });
    if (runner.isRunning(id)) return reply.code(409).send({ error: 'A aula está sendo produzida agora. Aguarde a etapa terminar.' });
    if (cur.status === 'roteiro_aprovado') return reply.code(409).send({ error: 'O roteiro desta aula já foi aprovado. Para mudar, duplique a aula (em breve) ou refaça a partir de uma etapa.' });
    const cols = ['topic', 'course_name', 'catalog_item_id', 'discipline', 'teacher_id', 'objectives', 'duration_min', 'modality', 'language', 'voice', 'references_text', 'materials_text'] as const;
    const sets: string[] = []; const params: unknown[] = [];
    for (const k of cols) if (k in body && b[k] !== undefined) { params.push(b[k]); sets.push(`${k} = $${params.length}`); }
    if ('ai_choices' in body && b.ai_choices) {
      const choices = { ...DEFAULT_CHOICES, ...cur.ai_choices, ...b.ai_choices };
      for (const [step, pid] of Object.entries(choices)) if (!providers.has(pid as string)) return reply.code(400).send({ error: `IA desconhecida para ${step}: ${pid}.` });
      params.push(JSON.stringify(choices)); sets.push(`ai_choices = $${params.length}`);
    }
    if (!sets.length) return { lesson: cur };
    params.push(id);
    await db.query(`UPDATE studio_lessons SET ${sets.join(', ')}, version = version + 1, updated_at = now() WHERE id = $${params.length}`, params);
    return { lesson: await loadLesson(id) };
  });

  /** Inicia ou continua a produção (retoma da etapa que falhou). */
  app.post('/lessons/:id/start', produce, async (req, reply) => {
    const { id } = uuid.parse(req.params);
    const cur = await loadLesson(id);
    if (!cur) return reply.code(404).send({ error: 'Aula não encontrada.' });
    if (runner.isRunning(id)) return reply.code(409).send({ error: 'A aula já está sendo produzida.' });
    if (!['rascunho', 'falhou'].includes(cur.status)) return reply.code(409).send({ error: 'Esta aula não está parada nem com falha.' });
    runner.start(id, req.currentUser!.id);
    return reply.code(202).send({ ok: true });
  });

  /** Refaz a partir de uma etapa (2 a 5). As versões anteriores do roteiro continuam guardadas. */
  app.post('/lessons/:id/redo', produce, async (req, reply) => {
    const { id } = uuid.parse(req.params);
    const { fromStep } = z.object({ fromStep: z.number().int().min(2).max(5) }).parse(req.body);
    const cur = await loadLesson(id);
    if (!cur) return reply.code(404).send({ error: 'Aula não encontrada.' });
    if (runner.isRunning(id)) return reply.code(409).send({ error: 'A aula está sendo produzida agora.' });
    if (cur.status === 'roteiro_aprovado') return reply.code(409).send({ error: 'O roteiro já foi aprovado.' });
    await db.query('DELETE FROM studio_steps WHERE lesson_id = $1 AND step >= $2', [id, fromStep]);
    await audit(db, { userId: req.currentUser!.id, action: 'studio.lesson_redo', entity: 'studio_lessons', entityId: id, ip: req.ip, details: { fromStep } });
    runner.start(id, req.currentUser!.id);
    return reply.code(202).send({ ok: true });
  });

  app.get('/lessons/:id/scripts/:version', produce, async (req, reply) => {
    const { id, version } = z.object({ id: z.string().uuid(), version: z.coerce.number().int().positive() }).parse(req.params);
    const { rows } = await db.query('SELECT * FROM studio_scripts WHERE lesson_id = $1 AND version = $2', [id, version]);
    if (!rows[0]) return reply.code(404).send({ error: 'Versão não encontrada.' });
    return { script: rows[0] };
  });

  /** O professor edita o roteiro: vira uma nova versão, conferida de novo. */
  app.post('/lessons/:id/scripts', produce, async (req, reply) => {
    const { id } = uuid.parse(req.params);
    const b = z.object({ baseVersion: z.number().int().positive(), content: scriptSchema }).parse(req.body);
    const cur = await loadLesson(id);
    if (!cur) return reply.code(404).send({ error: 'Aula não encontrada.' });
    if (cur.status !== 'aguardando_aprovacao') return reply.code(409).send({ error: 'O roteiro só pode ser editado enquanto aguarda a aprovação.' });
    const latest = (await db.query('SELECT version FROM studio_scripts WHERE lesson_id = $1 ORDER BY version DESC LIMIT 1', [id])).rows[0];
    if (!latest || latest.version !== b.baseVersion) return reply.code(409).send({ error: 'Existe uma versão mais nova do roteiro. Recarregue a página antes de salvar.' });
    const research = (await db.query(`SELECT output FROM studio_steps WHERE lesson_id = $1 AND step = 2 AND status = 'concluida'`, [id])).rows[0]?.output;
    const valid = new Set<string>([...((research?.sources ?? []) as { id: string }[]).map((s) => s.id), ...teacherSourceCodes(cur)]);
    const checks = checkScript(b.content, valid, cur.duration_min);
    const { rows } = await db.query(
      `INSERT INTO studio_scripts (lesson_id, version, content, origin, checks, created_by) VALUES ($1, $2, $3, 'edicao', $4, $5) RETURNING *`,
      [id, latest.version + 1, JSON.stringify(b.content), JSON.stringify(checks), req.currentUser!.id]);
    await audit(db, { userId: req.currentUser!.id, action: 'studio.script_edited', entity: 'studio_lessons', entityId: id, ip: req.ip, details: { version: latest.version + 1 } });
    return reply.code(201).send({ script: rows[0] });
  });

  /** Etapa 7: materializa cenas a partir do roteiro aprovado, sem alterar sua versão congelada. */
  app.post('/lessons/:id/scenes/generate', produce, async (req, reply) => {
    const { id } = uuid.parse(req.params);
    const lesson = await loadLesson(id);
    if (!lesson) return reply.code(404).send({ error: 'Aula não encontrada.' });
    if (lesson.status !== 'roteiro_aprovado' || !lesson.approved_script_id) {
      return reply.code(409).send({ error: 'Aprove o roteiro antes de gerar as cenas.' });
    }
    const approved = (await db.query(
      `SELECT id, content FROM studio_scripts WHERE id = $1 AND lesson_id = $2 AND approved_at IS NOT NULL`,
      [lesson.approved_script_id, id],
    )).rows[0];
    if (!approved) return reply.code(409).send({ error: 'A versão aprovada do roteiro não foi encontrada.' });
    const drafts = createSceneDrafts(scriptSchema.parse(approved.content));
    if (!drafts.length) return reply.code(422).send({ error: 'O roteiro aprovado não contém trechos para transformar em cenas.' });
    for (const scene of drafts) {
      await db.query(
        `INSERT INTO studio_scenes
          (lesson_id, script_id, chapter_index, segment_index, sequence, narration_text, visual_type,
           visual_description, screen_text, formula, source_codes, estimated_seconds)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)
         ON CONFLICT (lesson_id, script_id, chapter_index, segment_index) DO NOTHING`,
        [id, approved.id, scene.chapterIndex, scene.segmentIndex, scene.sequence, scene.narrationText,
          scene.visualType, scene.visualDescription, scene.screenText, scene.formula, scene.sourceCodes, scene.estimatedSeconds],
      );
    }
    const result = await db.query(
      `SELECT id, script_id, chapter_index, segment_index, sequence, narration_text, visual_type,
              visual_description, screen_text, formula, source_codes, estimated_seconds, status, audio_path, audio_duration_ms, audio_cost_usd, visual_path, whiteboard_asset_id
         FROM studio_scenes WHERE lesson_id = $1 AND script_id = $2 ORDER BY sequence`, [id, approved.id]);
    await db.query(
      `INSERT INTO studio_steps (lesson_id, step, status, provider, output, finished_at)
       VALUES ($1, 7, 'concluida', 'sistema', $2, now())
       ON CONFLICT (lesson_id, step) DO UPDATE SET status = 'concluida', provider = 'sistema', output = EXCLUDED.output,
         error = NULL, finished_at = now()`,
      [id, JSON.stringify({ scriptId: approved.id, sceneCount: result.rows.length })],
    );
    await audit(db, { userId: req.currentUser!.id, action: 'studio.scenes_generated', entity: 'studio_lessons', entityId: id, ip: req.ip, details: { scriptId: approved.id, sceneCount: result.rows.length } });
    return { scenes: result.rows.map(withFormulaText), count: result.rows.length, estimatedSeconds: result.rows.reduce((n, scene) => n + Number(scene.estimated_seconds), 0) };
  });

  app.get('/lessons/:id/scenes', produce, async (req, reply) => {
    const { id } = uuid.parse(req.params);
    const lesson = await loadLesson(id);
    if (!lesson) return reply.code(404).send({ error: 'Aula não encontrada.' });
    const { rows } = await db.query(
      `SELECT id, script_id, chapter_index, segment_index, sequence, narration_text, visual_type,
              visual_description, screen_text, formula, source_codes, estimated_seconds, status, audio_path, audio_duration_ms, audio_cost_usd, visual_path, whiteboard_asset_id
         FROM studio_scenes WHERE lesson_id = $1 ORDER BY sequence`, [id]);
    return { scenes: rows.map(withFormulaText) };
  });

  /** Etapa 8: gera narração por cena. Só executa com roteiro aprovado e chave Gemini no backend. */
  app.post('/lessons/:id/audio/generate', produce, async (req, reply) => {
    const { id } = uuid.parse(req.params);
    const body = z.object({ voice: z.string().trim().min(1).max(80).optional(), force: z.boolean().default(false) }).default({ force: false }).parse(req.body ?? {});
    const lesson = await loadLesson(id);
    if (!lesson) return reply.code(404).send({ error: 'Aula não encontrada.' });
    if (lesson.status !== 'roteiro_aprovado' || !lesson.approved_script_id) return reply.code(409).send({ error: 'Aprove o roteiro antes de gerar a narração.' });
    if (!['ilustrada','whiteboard'].includes(lesson.modality)) return reply.code(409).send({ error: 'A narração automática é usada nas aulas ilustradas e de quadro branco. Nas aulas com avatar, a voz vem do HeyGen.' });
    if (!config.GEMINI_API_KEY) return reply.code(503).send({ error: 'Configure GEMINI_API_KEY no backend para gerar a narração.' });
    const allScenes = await db.query(
      `SELECT id, narration_text, estimated_seconds, audio_path FROM studio_scenes
        WHERE lesson_id = $1 AND script_id = $2 ORDER BY sequence`, [id, lesson.approved_script_id]);
    if (!allScenes.rows.length) return reply.code(409).send({ error: 'Gere as cenas da aula antes da narração (etapa 7).' });
    // Por padrão só narra o que falta: refazer tudo custa de novo e precisa ser pedido explicitamente.
    const scenes = { rows: body.force ? allScenes.rows : allScenes.rows.filter((x) => !x.audio_path) };
    if (!scenes.rows.length) return { generated: [], failures: [], totalCostUsd: 0, complete: true, skipped: allScenes.rows.length };
    const budget = (await db.query('SELECT monthly_limit_usd, per_lesson_limit_usd FROM studio_cost_budgets WHERE id=1')).rows[0] ?? {};
    const monthSpend = await db.query(
      `WITH ai AS (
         SELECT st.lesson_id, SUM((COALESCE(r.input_tokens,0)*p.input_usd_per_mtok + COALESCE(r.output_tokens,0)*p.output_usd_per_mtok)/1000000)::numeric AS amount
           FROM studio_steps st CROSS JOIN LATERAL unnest(st.ai_request_ids) req_id
           JOIN ai_responses r ON r.request_id=req_id JOIN ai_model_prices p ON p.model=r.model
          GROUP BY st.lesson_id
       ), tts AS (SELECT lesson_id, SUM(COALESCE(audio_cost_usd,0))::numeric AS amount FROM studio_scenes GROUP BY lesson_id)
       SELECT COALESCE(SUM(COALESCE(ai.amount,0)+COALESCE(tts.amount,0)),0)::float8 AS amount
         FROM studio_lessons l LEFT JOIN ai ON ai.lesson_id=l.id LEFT JOIN tts ON tts.lesson_id=l.id
        WHERE l.created_at >= date_trunc('month', now())`);
    const lessonSpend = await db.query(
      `WITH ai AS (SELECT st.lesson_id, SUM((COALESCE(r.input_tokens,0)*p.input_usd_per_mtok + COALESCE(r.output_tokens,0)*p.output_usd_per_mtok)/1000000)::numeric AS amount
                     FROM studio_steps st CROSS JOIN LATERAL unnest(st.ai_request_ids) req_id JOIN ai_responses r ON r.request_id=req_id JOIN ai_model_prices p ON p.model=r.model GROUP BY st.lesson_id),
            tts AS (SELECT lesson_id, SUM(COALESCE(audio_cost_usd,0))::numeric AS amount FROM studio_scenes WHERE lesson_id=$1 GROUP BY lesson_id)
       SELECT (COALESCE(ai.amount,0)+COALESCE(tts.amount,0))::float8 AS amount FROM studio_lessons l LEFT JOIN ai ON ai.lesson_id=l.id LEFT JOIN tts ON tts.lesson_id=l.id WHERE l.id=$1`, [id]);
    const estimatedSeconds = scenes.rows.reduce((sum, scene) => sum + Number(scene.estimated_seconds ?? 0), 0);
    const estimatedTts = estimateTtsCost(estimatedSeconds, config.GEMINI_TTS_USD_PER_MIN);
    const projectedMonth = Number(monthSpend.rows[0]?.amount ?? 0) + estimatedTts;
    const projectedLesson = Number(lessonSpend.rows[0]?.amount ?? 0) + estimatedTts;
    if (budget.monthly_limit_usd !== null && budget.monthly_limit_usd !== undefined && budgetExceeded(projectedMonth, Number(budget.monthly_limit_usd))) {
      return reply.code(409).send({ error: `Limite mensal do AI Studio seria ultrapassado. Estimativa adicional: US$ ${estimatedTts.toFixed(4)}; projeção do mês: US$ ${projectedMonth.toFixed(4)}; limite: US$ ${Number(budget.monthly_limit_usd).toFixed(4)}.` });
    }
    if (budget.per_lesson_limit_usd !== null && budget.per_lesson_limit_usd !== undefined && budgetExceeded(projectedLesson, Number(budget.per_lesson_limit_usd))) {
      return reply.code(409).send({ error: `Limite por aula seria ultrapassado. Estimativa adicional: US$ ${estimatedTts.toFixed(4)}; projeção da aula: US$ ${projectedLesson.toFixed(4)}; limite: US$ ${Number(budget.per_lesson_limit_usd).toFixed(4)}.` });
    }
    const voice = body.voice ?? (lesson.voice && lesson.voice !== 'gemini' ? lesson.voice : config.GEMINI_TTS_VOICE);
    try { return await withLessonLock(id, 'narração', async () => {
    const generated: Array<{ sceneId: string; durationMs: number; costUsd: number }> = [];
    const failures: Array<{ sceneId: string; error: string }> = [];
    for (const scene of scenes.rows) {
      try {
        const audio = await synthesizeGemini({
          apiKey: config.GEMINI_API_KEY, model: config.GEMINI_TTS_MODEL, voice,
          text: scene.narration_text, timeoutMs: config.AI_TIMEOUT_SECONDS * 1000, fetchFn: deps.fetchFn,
        });
        const relativePath = await saveSceneAudio(config.STUDIO_MEDIA_DIR, id, scene.id, audio.wav);
        const costUsd = Math.round((audio.durationMs / 60_000) * config.GEMINI_TTS_USD_PER_MIN * 1_000_000) / 1_000_000;
        await db.query(
          `UPDATE studio_scenes SET audio_path = $2, audio_mime = $3, audio_duration_ms = $4,
             audio_model = $5, audio_voice = $6, audio_cost_usd = $7, audio_generated_at = now(), status = 'concluida'
           WHERE id = $1`,
          [scene.id, relativePath, audio.mimeType, audio.durationMs, config.GEMINI_TTS_MODEL, voice, costUsd]);
        generated.push({ sceneId: scene.id, durationMs: audio.durationMs, costUsd });
      } catch (error) {
        const message = error instanceof Error ? error.message.slice(0, 1000) : 'Falha desconhecida na narração.';
        await db.query(`UPDATE studio_scenes SET status = 'falhou' WHERE id = $1`, [scene.id]);
        failures.push({ sceneId: scene.id, error: message });
        break; // evita continuar consumindo créditos após uma falha de integração.
      }
    }
    const totalCost = generated.reduce((sum, item) => sum + item.costUsd, 0);
    const remaining = (await db.query(`SELECT count(*)::int AS n FROM studio_scenes WHERE lesson_id=$1 AND script_id=$2 AND audio_path IS NULL`, [id, lesson.approved_script_id])).rows[0].n as number;
    await db.query(
      `INSERT INTO studio_steps (lesson_id, step, status, provider, output, error, finished_at)
       VALUES ($1, 8, $2, 'gemini-tts', $3, $4, now())
       ON CONFLICT (lesson_id, step) DO UPDATE SET status = EXCLUDED.status, provider = EXCLUDED.provider,
         output = EXCLUDED.output, error = EXCLUDED.error, finished_at = now()`,
      [id, failures.length ? 'falhou' : remaining ? 'executando' : 'concluida', JSON.stringify({ generated, totalCostUsd: totalCost, voice, model: config.GEMINI_TTS_MODEL }), failures[0]?.error ?? null]);
    await audit(db, { userId: req.currentUser!.id, action: 'studio.audio_generated', entity: 'studio_lessons', entityId: id, ip: req.ip,
      details: { generatedCount: generated.length, failedCount: failures.length, totalCostUsd: totalCost, voice, model: config.GEMINI_TTS_MODEL } });
    return { generated, failures, totalCostUsd: totalCost, complete: failures.length === 0 && remaining === 0 };
    }); } catch (error) {
      if (error instanceof LessonBusyError) return reply.code(409).send({ error: error.message });
      throw error;
    }
  });

  /** Etapa 9: gera slides SVG 16:9 localmente, sem custo de API e sem interpretar markup externo. */
  app.post('/lessons/:id/visuals/generate', produce, async (req, reply) => {
    const { id } = uuid.parse(req.params);
    const lesson = await loadLesson(id);
    if (!lesson) return reply.code(404).send({ error: 'Aula não encontrada.' });
    if (lesson.status !== 'roteiro_aprovado' || !lesson.approved_script_id) return reply.code(409).send({ error: 'Aprove o roteiro antes de gerar os visuais.' });
    const { rows } = await db.query(
      `SELECT s.id, s.sequence, s.visual_type, s.visual_description, s.screen_text, s.formula, c.titulo AS chapter
         FROM studio_scenes s JOIN studio_scripts sc ON sc.id = s.script_id
         LEFT JOIN LATERAL (SELECT value->>'titulo' AS titulo FROM jsonb_array_elements(sc.content->'capitulos') WITH ORDINALITY AS x(value, ord)
           WHERE ord - 1 = s.chapter_index LIMIT 1) c ON true
        WHERE s.lesson_id = $1 AND s.script_id = $2 ORDER BY s.sequence`, [id, lesson.approved_script_id]);
    if (!rows.length) return reply.code(409).send({ error: 'Gere as cenas da aula antes dos visuais (etapa 7).' });
    for (const scene of rows) {
      const svg = renderSceneSvg({ title: lesson.topic, chapter: scene.chapter ?? '', sequence: scene.sequence,
        visualType: scene.visual_type, description: scene.visual_description, screenText: scene.screen_text, formula: scene.formula });
      const visualPath = await saveSceneSvg(config.STUDIO_MEDIA_DIR, id, scene.id, svg);
      await db.query(`UPDATE studio_scenes SET visual_path = $2, visual_generated_at = now() WHERE id = $1`, [scene.id, visualPath]);
    }
    await db.query(
      `INSERT INTO studio_steps (lesson_id, step, status, provider, output, finished_at)
       VALUES ($1, 9, 'concluida', 'sistema-svg', $2, now())
       ON CONFLICT (lesson_id, step) DO UPDATE SET status = 'concluida', provider = 'sistema-svg', output = EXCLUDED.output, error = NULL, finished_at = now()`,
      [id, JSON.stringify({ visualCount: rows.length, format: 'SVG', resolution: '1920x1080' })]);
    await audit(db, { userId: req.currentUser!.id, action: 'studio.visuals_generated', entity: 'studio_lessons', entityId: id, ip: req.ip, details: { visualCount: rows.length, format: 'SVG' } });
    return { count: rows.length, format: 'SVG', resolution: '1920x1080' };
  });

  /** Entrega slide SVG autenticado para prévia e montagem posterior. */
  app.get('/lessons/:id/scenes/:sceneId/visual', produce, async (req, reply) => {
    const params = z.object({ id: z.string().uuid(), sceneId: z.string().uuid() }).parse(req.params);
    const { rows } = await db.query(`SELECT visual_path FROM studio_scenes WHERE id = $1 AND lesson_id = $2`, [params.sceneId, params.id]);
    if (!rows[0]?.visual_path) return reply.code(404).send({ error: 'Visual ainda não foi gerado para esta cena.' });
    const root = path.resolve(config.STUDIO_MEDIA_DIR);
    const full = path.resolve(root, rows[0].visual_path);
    if (!full.startsWith(`${root}${path.sep}`)) return reply.code(400).send({ error: 'Caminho de visual inválido.' });
    try { return reply.type('image/svg+xml').header('cache-control', 'private, no-store').send(await readFile(full, 'utf8')); }
    catch { return reply.code(404).send({ error: 'Arquivo visual não encontrado no armazenamento local.' }); }
  });

  /** Entrega áudio de uma cena somente a usuário autenticado com permissão de produção. */
  app.get('/lessons/:id/scenes/:sceneId/audio', produce, async (req, reply) => {
    const params = z.object({ id: z.string().uuid(), sceneId: z.string().uuid() }).parse(req.params);
    const { rows } = await db.query(`SELECT audio_path FROM studio_scenes WHERE id = $1 AND lesson_id = $2`, [params.sceneId, params.id]);
    if (!rows[0]?.audio_path) return reply.code(404).send({ error: 'Áudio ainda não foi gerado para esta cena.' });
    return sendMediaFile(req, reply, config.STUDIO_MEDIA_DIR, rows[0].audio_path, 'audio/wav', 'Arquivo de áudio não encontrado no armazenamento local.');
  });

  // ---------------- Biblioteca científica vetorial / quadro branco ----------------
  app.get('/whiteboard/assets', produce, async (req) => {
    const query = z.object({ status: z.enum(['pending','approved','rejected']).optional() }).parse(req.query);
    const { rows } = await db.query(
      `SELECT a.id,a.title,a.category,a.description,a.status,a.created_at,a.reviewed_at,
              c.name AS created_by_name,r.name AS reviewed_by_name
         FROM studio_whiteboard_assets a LEFT JOIN users c ON c.id=a.created_by LEFT JOIN users r ON r.id=a.reviewed_by
        WHERE ($1::text IS NULL OR a.status=$1) ORDER BY a.updated_at DESC LIMIT 300`, [query.status ?? null]);
    return { assets: rows };
  });

  app.post('/whiteboard/assets', teachersPerm, async (req, reply) => {
    const body = z.object({ title: z.string().trim().min(3).max(200), category: z.string().trim().min(2).max(100), description: txt(2000).default(''), svg: z.string().min(20).max(500000) }).parse(req.body);
    let svg: string;
    try { svg = sanitizeWhiteboardSvg(body.svg); } catch (error) { return reply.code(400).send({ error: error instanceof Error ? error.message : 'SVG inválido.' }); }
    const { rows } = await db.query(
      `INSERT INTO studio_whiteboard_assets(title,category,description,svg_content,created_by)
       VALUES($1,$2,$3,$4,$5) RETURNING id,title,category,description,status,created_at`,
      [body.title, body.category, body.description, svg, req.currentUser!.id]);
    await audit(db, { userId:req.currentUser!.id, action:'studio.whiteboard_asset_created', entity:'studio_whiteboard_assets', entityId:rows[0].id, ip:req.ip, details:{ title:body.title, category:body.category } });
    return reply.code(201).send({ asset:rows[0] });
  });

  app.post('/whiteboard/assets/:id/review', { preHandler: app.requirePermission('studio.approve') }, async (req, reply) => {
    const { id } = uuid.parse(req.params);
    const body = z.object({ decision:z.enum(['approved','rejected']), note:txt(2000).default('') }).parse(req.body);
    const { rows } = await db.query(
      `UPDATE studio_whiteboard_assets SET status=$2,reviewed_by=$3,reviewed_at=now(),review_note=$4,updated_at=now()
        WHERE id=$1 RETURNING id,title,category,status,reviewed_at`, [id,body.decision,req.currentUser!.id,body.note]);
    if (!rows[0]) return reply.code(404).send({ error:'Desenho não encontrado.' });
    await audit(db, { userId:req.currentUser!.id, action:'studio.whiteboard_asset_reviewed', entity:'studio_whiteboard_assets', entityId:id, ip:req.ip, details:{ decision:body.decision, note:body.note } });
    return { asset:rows[0] };
  });

  app.get('/whiteboard/assets/:id/preview', produce, async (req, reply) => {
    const { id } = uuid.parse(req.params);
    const { rows } = await db.query(`SELECT svg_content,status FROM studio_whiteboard_assets WHERE id=$1`,[id]);
    if (!rows[0]) return reply.code(404).send({ error:'Desenho não encontrado.' });
    if (rows[0].status !== 'approved' && !req.currentUser!.isSuperadmin && !req.currentUser!.permissions.includes('studio.approve')) return reply.code(403).send({ error:'Prévia de desenho pendente exige permissão de aprovação.' });
    return reply.type('image/svg+xml').header('cache-control','private, no-store').header('content-security-policy',"default-src 'none'; style-src 'unsafe-inline'").send(rows[0].svg_content);
  });

  app.put('/lessons/:id/scenes/:sceneId/whiteboard-asset', produce, async (req, reply) => {
    const params = z.object({ id:z.string().uuid(), sceneId:z.string().uuid() }).parse(req.params);
    const body = z.object({ assetId:z.string().uuid().nullable() }).parse(req.body);
    const lesson = await loadLesson(params.id);
    if (!lesson) return reply.code(404).send({ error:'Aula não encontrada.' });
    if (lesson.modality !== 'whiteboard') return reply.code(409).send({ error:'A associação de desenhos é exclusiva da modalidade quadro branco.' });
    if (body.assetId) {
      const asset = await db.query(`SELECT id FROM studio_whiteboard_assets WHERE id=$1 AND status='approved'`,[body.assetId]);
      if (!asset.rows[0]) return reply.code(409).send({ error:'Selecione um desenho vetorial aprovado.' });
    }
    const result = await db.query(`UPDATE studio_scenes SET whiteboard_asset_id=$3 WHERE id=$1 AND lesson_id=$2 RETURNING id,whiteboard_asset_id`,[params.sceneId,params.id,body.assetId]);
    if (!result.rows[0]) return reply.code(404).send({ error:'Cena não encontrada.' });
    await audit(db,{userId:req.currentUser!.id,action:'studio.whiteboard_asset_assigned',entity:'studio_scenes',entityId:params.sceneId,ip:req.ip,details:{assetId:body.assetId}});
    return { scene:result.rows[0] };
  });

  app.post('/lessons/:id/video/whiteboard-render', produce, async (req, reply) => {
    const { id } = uuid.parse(req.params);
    const lesson = await loadLesson(id);
    if (!lesson) return reply.code(404).send({ error:'Aula não encontrada.' });
    if (lesson.modality !== 'whiteboard' || lesson.status !== 'roteiro_aprovado' || !lesson.approved_script_id) return reply.code(409).send({ error:'A aula precisa ser da modalidade quadro branco e ter roteiro aprovado.' });
    const { rows } = await db.query(
      `SELECT s.id,s.sequence,s.narration_text,s.audio_path,s.audio_duration_ms,a.svg_content
         FROM studio_scenes s LEFT JOIN studio_whiteboard_assets a ON a.id=s.whiteboard_asset_id AND a.status='approved'
        WHERE s.lesson_id=$1 AND s.script_id=$2 ORDER BY s.sequence`,[id,lesson.approved_script_id]);
    if (!rows.length || rows.some((s) => !s.audio_path || !s.audio_duration_ms || !s.svg_content)) return reply.code(409).send({ error:'Todas as cenas precisam ter áudio e um desenho vetorial aprovado associado.' });
    try {
      const result = await withLessonLock(id, 'montagem do quadro branco', () => renderWhiteboardLessonVideo({
        root:config.STUDIO_MEDIA_DIR, lessonId:id,
        scenes:rows.map((s) => ({ id:s.id,sequence:Number(s.sequence),narrationText:s.narration_text,audioPath:s.audio_path,visualPath:'',audioDurationMs:Number(s.audio_duration_ms),whiteboardSvg:s.svg_content })),
        ffmpegPath:config.FFMPEG_PATH,timeoutMs:config.STUDIO_RENDER_TIMEOUT_SECONDS*1000,
      }));
      await db.query(`UPDATE studio_lessons SET video_path=$2,subtitles_path=$3,video_duration_ms=$4,video_generated_at=now(),video_approved_at=NULL,video_approved_by=NULL,video_approval_note='',updated_at=now() WHERE id=$1`,[id,result.videoPath,result.subtitlePath,result.durationMs]);
      for (const step of [11,12,13,14]) await db.query(
        `INSERT INTO studio_steps(lesson_id,step,status,provider,output,finished_at) VALUES($1,$2,'concluida',$3,$4,now())
         ON CONFLICT(lesson_id,step) DO UPDATE SET status='concluida',provider=EXCLUDED.provider,output=EXCLUDED.output,error=NULL,finished_at=now()`,
        [id,step,step===13?'sistema-srt':'ffmpeg-whiteboard',JSON.stringify({...result,resolution:'1920x1080',animation:'progressive-reveal'})]);
      await audit(db,{userId:req.currentUser!.id,action:'studio.whiteboard_video_rendered',entity:'studio_lessons',entityId:id,ip:req.ip,details:{sceneCount:result.sceneCount,durationMs:result.durationMs}});
      return {...result,resolution:'1920x1080',animation:'progressive-reveal',videoUrl:`/api/studio/lessons/${id}/video`,subtitlesUrl:`/api/studio/lessons/${id}/subtitles`};
    } catch (error) {
      if (error instanceof LessonBusyError) return reply.code(409).send({ error: error.message });
      const message=error instanceof Error?error.message.slice(0,2000):'Falha na renderização quadro branco.';
      await audit(db,{userId:req.currentUser!.id,action:'studio.whiteboard_video_render_failed',entity:'studio_lessons',entityId:id,ip:req.ip,details:{error:message}});
      return reply.code(500).send({error:message});
    }
  });

  /** Etapa 10: envia o roteiro aprovado ao HeyGen para gerar o professor-avatar. Só dispara com consentimento vigente. */
  app.post('/lessons/:id/avatar/generate', produce, async (req, reply) => {
    const { id } = uuid.parse(req.params);
    const lesson = await loadLesson(id);
    if (!lesson) return reply.code(404).send({ error: 'Aula não encontrada.' });
    if (lesson.status !== 'roteiro_aprovado' || !lesson.approved_script_id) return reply.code(409).send({ error: 'Aprove o roteiro antes de gerar o avatar.' });
    if (!['avatar', 'hibrida'].includes(lesson.modality)) return reply.code(409).send({ error: 'A geração de avatar está disponível para as modalidades A (avatar) e D (híbrida).' });
    if (!config.HEYGEN_API_KEY) return reply.code(503).send({ error: 'Configure HEYGEN_API_KEY no backend para habilitar o HeyGen.' });
    const teacher = (await db.query(
      `SELECT id, name, heygen_avatar_id, heygen_voice_id FROM studio_teachers WHERE id = $1 AND active = true`, [lesson.teacher_id],
    )).rows[0];
    if (!teacher) return reply.code(409).send({ error: 'Cadastre um professor ativo nesta aula.' });
    if (!(await activeConsent(db, teacher.id))) return reply.code(409).send({ error: 'O professor não possui autorização vigente de uso de imagem e voz.' });
    if (!teacher.heygen_avatar_id || !teacher.heygen_voice_id) return reply.code(409).send({ error: 'Cadastre o ID do avatar e o ID da voz HeyGen no perfil do professor.' });
    if (lesson.heygen_video_id && lesson.heygen_video_status !== 'failed') {
      return reply.code(409).send({ error: 'Esta aula já possui uma geração HeyGen em andamento ou concluída. Atualize o status antes de pedir outra (só é possível gerar de novo depois de uma falha).' });
    }
    const approved = (await db.query(
      `SELECT content FROM studio_scripts WHERE id = $1 AND lesson_id = $2 AND approved_at IS NOT NULL`,
      [lesson.approved_script_id, id],
    )).rows[0];
    if (!approved) return reply.code(409).send({ error: 'A versão aprovada do roteiro não foi encontrada.' });
    const content = scriptSchema.parse(approved.content);
    const script = content.capitulos.flatMap((chapter) => chapter.trechos.map((segment) => segment.fala.trim())).filter(Boolean).join('\n\n');
    if (!script) return reply.code(422).send({ error: 'O roteiro aprovado não possui falas para o avatar.' });
    try {
      const result = await createHeyGenAvatarVideo({
        apiKey: config.HEYGEN_API_KEY, avatarId: teacher.heygen_avatar_id, voiceId: teacher.heygen_voice_id,
        script, title: `InstitutoVet — ${lesson.topic}`, idempotencyKey: `studio-${id}-${lesson.approved_script_id}-${Number(lesson.heygen_generation_attempt ?? 0) + 1}`, 
        aspectRatio: '16:9', resolution: '1080p', fetchFn: deps.fetchFn,
      });
      await db.query(
        `UPDATE studio_lessons SET heygen_video_id=$2, heygen_video_status=$3, heygen_video_url=NULL,
          heygen_video_failure=NULL, heygen_video_duration_seconds=NULL, heygen_video_generated_at=now(),
          heygen_generation_attempt=heygen_generation_attempt+1, updated_at=now() WHERE id=$1`,
        [id, result.videoId, normalizeHeyGenStatus(result.status) === 'unknown' ? 'pending' : normalizeHeyGenStatus(result.status)],
      );
      await db.query(
        `INSERT INTO studio_steps (lesson_id, step, status, provider, output, started_at)
         VALUES ($1, 10, 'executando', 'heygen', $2, now())
         ON CONFLICT (lesson_id, step) DO UPDATE SET status='executando', provider='heygen', output=EXCLUDED.output, error=NULL, started_at=now(), finished_at=NULL`,
        [id, JSON.stringify({ videoId: result.videoId, status: result.status, scriptCharacters: script.length })],
      );
      await audit(db, { userId: req.currentUser!.id, action: 'studio.avatar_generation_started', entity: 'studio_lessons', entityId: id, ip: req.ip,
        details: { provider: 'heygen', videoId: result.videoId, teacherId: teacher.id, scriptCharacters: script.length } });
      return reply.code(202).send({ videoId: result.videoId, status: result.status, message: 'Geração enviada ao HeyGen. Consulte o status para acompanhar.' });
    } catch (error) {
      const message = error instanceof Error ? error.message.slice(0, 1500) : 'Falha ao solicitar vídeo ao HeyGen.';
      await audit(db, { userId: req.currentUser!.id, action: 'studio.avatar_generation_failed', entity: 'studio_lessons', entityId: id, ip: req.ip, details: { error: message } });
      return reply.code(502).send({ error: message });
    }
  });

  /** Consulta o status HeyGen sem iniciar uma nova geração; a URL temporária só é devolvida ao usuário autenticado. */
  app.get('/lessons/:id/avatar/status', produce, async (req, reply) => {
    const { id } = uuid.parse(req.params);
    const lesson = await loadLesson(id);
    if (!lesson) return reply.code(404).send({ error: 'Aula não encontrada.' });
    if (!lesson.heygen_video_id) return reply.code(404).send({ error: 'Nenhuma geração de avatar foi iniciada para esta aula.' });
    if (!config.HEYGEN_API_KEY) return reply.code(503).send({ error: 'HEYGEN_API_KEY não está configurada no backend.' });
    try {
      const status = await getHeyGenAvatarVideo({ apiKey: config.HEYGEN_API_KEY, videoId: lesson.heygen_video_id, fetchFn: deps.fetchFn });
      await db.query(
        `UPDATE studio_lessons SET heygen_video_status=$2, heygen_video_url=$3, heygen_video_failure=$4,
          heygen_video_duration_seconds=$5, updated_at=now() WHERE id=$1`,
        [id, status.status, status.videoUrl, status.failureMessage, status.duration],
      );
      if (status.status === 'completed' || status.status === 'failed') {
        await db.query(
          `INSERT INTO studio_steps (lesson_id, step, status, provider, output, error, finished_at)
           VALUES ($1, 10, $2, 'heygen', $3, $4, now())
           ON CONFLICT (lesson_id, step) DO UPDATE SET status=EXCLUDED.status, output=EXCLUDED.output, error=EXCLUDED.error, finished_at=now()`,
          [id, status.status === 'completed' ? 'concluida' : 'falhou', JSON.stringify({ videoId: status.videoId, duration: status.duration }), status.failureMessage],
        );
      }
      return { videoId: status.videoId, status: status.status, videoUrl: status.videoUrl, failureMessage: status.failureMessage, duration: status.duration,
        videoPageUrl: `https://app.heygen.com/videos/${encodeURIComponent(status.videoId)}` };
    } catch (error) {
      const message = error instanceof Error ? error.message.slice(0, 1500) : 'Falha ao consultar status no HeyGen.';
      return reply.code(502).send({ error: message });
    }
  });

  /** Baixa para o armazenamento local o vídeo concluído do HeyGen, validando domínio, HTTPS e tamanho. */
  app.post('/lessons/:id/avatar/download', produce, async (req, reply) => {
    const { id } = uuid.parse(req.params);
    const lesson = await loadLesson(id);
    if (!lesson) return reply.code(404).send({ error: 'Aula não encontrada.' });
    if (!['avatar', 'hibrida'].includes(lesson.modality)) return reply.code(409).send({ error: 'O download do avatar é usado nas modalidades A (avatar) e D (híbrida).' });
    if (!lesson.heygen_video_id || !config.HEYGEN_API_KEY) return reply.code(409).send({ error: 'Não há geração HeyGen concluída ou a chave de API não está configurada.' });
    const relativePath = path.join(id, 'avatar-heygen.mp4');
    const fullPath = path.resolve(config.STUDIO_MEDIA_DIR, relativePath);
    try { return await withLessonLock(id, 'download do avatar', async () => {
      // Consulta uma URL assinada recente; não depende de um link temporário salvo anteriormente.
      const fresh = await getHeyGenAvatarVideo({ apiKey: config.HEYGEN_API_KEY, videoId: lesson.heygen_video_id, fetchFn: deps.fetchFn });
      if (fresh.status !== 'completed' || !fresh.videoUrl) return reply.code(409).send({ error: 'O HeyGen ainda não disponibilizou o arquivo final do avatar.' });
      await db.query('UPDATE studio_lessons SET heygen_video_status=$2, heygen_video_url=$3, heygen_video_duration_seconds=$4 WHERE id=$1', [id, fresh.status, fresh.videoUrl, fresh.duration]);
      await (await import('node:fs/promises')).rm(fullPath, { force: true });
      const result = await downloadHeyGenMedia({ url: fresh.videoUrl, destination: fullPath, fetchFn: deps.fetchFn });
      await db.query('UPDATE studio_lessons SET heygen_video_file_path=$2, updated_at=now() WHERE id=$1', [id, relativePath]);
      if (lesson.modality === 'avatar') {
        // Modalidade A: o vídeo do professor é o vídeo final da aula e segue para a revisão humana.
        await db.query(`UPDATE studio_lessons SET video_path=$2, subtitles_path=NULL, video_duration_ms=$3, video_generated_at=now(),
                          video_approved_at=NULL, video_approved_by=NULL, video_approval_note='', updated_at=now() WHERE id=$1`,
          [id, relativePath, fresh.duration ? Math.round(fresh.duration * 1000) : null]);
        for (const step of [11, 12, 14]) await db.query(
          `INSERT INTO studio_steps(lesson_id,step,status,provider,output,finished_at) VALUES($1,$2,'concluida','heygen',$3,now())
           ON CONFLICT(lesson_id,step) DO UPDATE SET status='concluida',provider='heygen',output=EXCLUDED.output,error=NULL,finished_at=now()`,
          [id, step, JSON.stringify({ source: 'heygen', durationSeconds: fresh.duration })]);
      }
      await audit(db, { userId: req.currentUser!.id, action: 'studio.avatar_downloaded', entity: 'studio_lessons', entityId: id, ip: req.ip,
        details: { bytes: result.bytes, contentType: result.contentType } });
      return { downloaded: true, bytes: result.bytes, videoUrl: lesson.modality === 'avatar' ? `/api/studio/lessons/${id}/video` : `/api/studio/lessons/${id}/avatar/file` };
    }); } catch (error) {
      if (error instanceof LessonBusyError) return reply.code(409).send({ error: error.message });
      const message = error instanceof Error ? error.message.slice(0, 1500) : 'Falha ao baixar o vídeo do HeyGen.';
      return reply.code(502).send({ error: message });
    }
  });

  app.get('/lessons/:id/avatar/file', produce, async (req, reply) => {
    const { id } = uuid.parse(req.params);
    const { rows } = await db.query('SELECT heygen_video_file_path FROM studio_lessons WHERE id=$1', [id]);
    const relative = rows[0]?.heygen_video_file_path;
    if (!relative) return reply.code(404).send({ error: 'O vídeo do avatar ainda não foi baixado.' });
    return sendMediaFile(req, reply, config.STUDIO_MEDIA_DIR, relative, 'video/mp4', 'Arquivo do avatar não encontrado no armazenamento.');
  });

  /** Modalidade híbrida: professor à esquerda (40%) e slides à direita (60%). */
  app.post('/lessons/:id/video/hybrid-render', produce, async (req, reply) => {
    const { id } = uuid.parse(req.params);
    const lesson = await loadLesson(id);
    if (!lesson) return reply.code(404).send({ error: 'Aula não encontrada.' });
    if (lesson.status !== 'roteiro_aprovado' || lesson.modality !== 'hibrida') return reply.code(409).send({ error: 'A composição 40/60 exige roteiro aprovado e modalidade D (híbrida).' });
    if (!lesson.heygen_video_file_path || !lesson.heygen_video_duration_seconds) return reply.code(409).send({ error: 'Gere o avatar no HeyGen, atualize o status e baixe o vídeo antes da composição.' });
    const { rows } = await db.query(
      `SELECT sequence, visual_path, audio_duration_ms, estimated_seconds FROM studio_scenes
        WHERE lesson_id=$1 AND script_id=$2 ORDER BY sequence`, [id, lesson.approved_script_id]);
    if (!rows.length || rows.some((scene) => !scene.visual_path)) return reply.code(409).send({ error: 'Gere as cenas e os slides antes da composição híbrida.' });
    try {
      const result = await withLessonLock(id, 'composição híbrida', () => renderHybridLessonVideo({
        root: config.STUDIO_MEDIA_DIR, lessonId: id, avatarVideoPath: lesson.heygen_video_file_path,
        avatarDurationMs: Math.round(Number(lesson.heygen_video_duration_seconds) * 1000),
        // A voz é a do avatar: cada slide fica na tela pelo tempo proporcional ao tamanho do seu trecho.
        scenes: rows.map((scene) => ({ sequence: Number(scene.sequence), visualPath: scene.visual_path, audioDurationMs: Number(scene.audio_duration_ms) || Number(scene.estimated_seconds) * 1000 })),
        ffmpegPath: config.FFMPEG_PATH, timeoutMs: config.STUDIO_RENDER_TIMEOUT_SECONDS * 1000,
      }));
      await db.query(`UPDATE studio_lessons SET hybrid_video_path=$2, hybrid_video_generated_at=now(), video_approved_at=NULL, video_approved_by=NULL, video_approval_note='', updated_at=now() WHERE id=$1`, [id, result.videoPath]);
      await audit(db, { userId: req.currentUser!.id, action: 'studio.hybrid_video_rendered', entity: 'studio_lessons', entityId: id, ip: req.ip,
        details: { sceneCount: result.sceneCount, durationMs: result.durationMs, resolution: result.resolution, layout: result.layout } });
      return { ...result, videoUrl: `/api/studio/lessons/${id}/video/hybrid` };
    } catch (error) {
      if (error instanceof LessonBusyError) return reply.code(409).send({ error: error.message });
      const message = error instanceof Error ? error.message.slice(0, 1800) : 'Falha na composição híbrida.';
      await audit(db, { userId: req.currentUser!.id, action: 'studio.hybrid_video_render_failed', entity: 'studio_lessons', entityId: id, ip: req.ip, details: { error: message } });
      return reply.code(500).send({ error: message });
    }
  });

  app.get('/lessons/:id/video/hybrid', produce, async (req, reply) => {
    const { id } = uuid.parse(req.params);
    const { rows } = await db.query('SELECT hybrid_video_path FROM studio_lessons WHERE id=$1', [id]);
    const relative = rows[0]?.hybrid_video_path;
    if (!relative) return reply.code(404).send({ error: 'Vídeo híbrido ainda não foi gerado.' });
    return sendMediaFile(req, reply, config.STUDIO_MEDIA_DIR, relative, 'video/mp4', 'Arquivo híbrido não encontrado no armazenamento.');
  });

  /** Etapas 11 a 14: sincroniza a duração pelo áudio real, monta MP4 1080p e gera SRT. */
  app.post('/lessons/:id/video/render', produce, async (req, reply) => {
    const { id } = uuid.parse(req.params);
    const lesson = await loadLesson(id);
    if (!lesson) return reply.code(404).send({ error: 'Aula não encontrada.' });
    if (lesson.status !== 'roteiro_aprovado' || !lesson.approved_script_id) return reply.code(409).send({ error: 'Aprove o roteiro antes de montar o vídeo.' });
    const { rows } = await db.query(
      `SELECT id, sequence, narration_text, audio_path, visual_path, audio_duration_ms
         FROM studio_scenes WHERE lesson_id = $1 AND script_id = $2 ORDER BY sequence`, [id, lesson.approved_script_id]);
    if (!rows.length) return reply.code(409).send({ error: 'Gere as cenas antes de montar o vídeo.' });
    const missing = rows.filter((s) => !s.audio_path || !s.visual_path || !s.audio_duration_ms);
    if (missing.length) return reply.code(409).send({ error: `${missing.length} cena(s) sem áudio ou visual. Gere a narração e os slides antes da montagem.` });
    await db.query(
      `INSERT INTO studio_steps (lesson_id, step, status, provider, output, started_at)
       VALUES ($1, 12, 'executando', 'ffmpeg', NULL, now())
       ON CONFLICT (lesson_id, step) DO UPDATE SET status='executando', provider='ffmpeg', error=NULL, started_at=now(), finished_at=NULL`, [id]);
    try {
      const result = await withLessonLock(id, 'montagem do vídeo', () => renderLessonVideo({
        root: config.STUDIO_MEDIA_DIR, lessonId: id, scenes: rows.map((s) => ({
          id: s.id, sequence: Number(s.sequence), narrationText: s.narration_text,
          audioPath: s.audio_path, visualPath: s.visual_path, audioDurationMs: Number(s.audio_duration_ms),
        })),
        ffmpegPath: config.FFMPEG_PATH,
        timeoutMs: config.STUDIO_RENDER_TIMEOUT_SECONDS * 1000,
      }));
      await db.query(
        `UPDATE studio_lessons SET video_path=$2, subtitles_path=$3, video_duration_ms=$4, video_generated_at=now(), video_approved_at=NULL, video_approved_by=NULL, video_approval_note='', updated_at=now() WHERE id=$1`,
        [id, result.videoPath, result.subtitlePath, result.durationMs]);
      for (const step of [11, 12, 13, 14]) {
        await db.query(
          `INSERT INTO studio_steps (lesson_id, step, status, provider, output, finished_at)
           VALUES ($1,$2,'concluida',$3,$4,now())
           ON CONFLICT (lesson_id,step) DO UPDATE SET status='concluida', provider=EXCLUDED.provider, output=EXCLUDED.output, error=NULL, finished_at=now()`,
          [id, step, step === 13 ? 'sistema-srt' : step === 14 ? 'mp4-h264' : 'ffmpeg', JSON.stringify({ ...result, resolution: '1920x1080', synchronization: 'audio-real' })]);
      }
      await audit(db, { userId: req.currentUser!.id, action: 'studio.video_rendered', entity: 'studio_lessons', entityId: id, ip: req.ip,
        details: { sceneCount: result.sceneCount, durationMs: result.durationMs, resolution: '1920x1080' } });
      return { ...result, resolution: '1920x1080', videoUrl: `/api/studio/lessons/${id}/video`, subtitlesUrl: `/api/studio/lessons/${id}/subtitles` };
    } catch (error) {
      if (error instanceof LessonBusyError) return reply.code(409).send({ error: error.message });
      const message = error instanceof Error ? error.message.slice(0, 2000) : 'Falha desconhecida na montagem do vídeo.';
      await db.query(
        `UPDATE studio_steps SET status='falhou', error=$2, finished_at=now() WHERE lesson_id=$1 AND step=12`, [id, message]);
      await audit(db, { userId: req.currentUser!.id, action: 'studio.video_render_failed', entity: 'studio_lessons', entityId: id, ip: req.ip, details: { error: message } });
      return reply.code(500).send({ error: message });
    }
  });

  /** Etapa 12: aprovação humana do arquivo final; aprovação do roteiro não aprova o vídeo. */
  app.post('/lessons/:id/video/approve', { preHandler: app.requirePermission('studio.approve') }, async (req, reply) => {
    const { id } = uuid.parse(req.params);
    const body = z.object({ note: txt(2000).default('') }).parse(req.body ?? {});
    const lesson = await loadLesson(id);
    if (!lesson) return reply.code(404).send({ error: 'Aula não encontrada.' });
    if (lesson.status !== 'roteiro_aprovado' || !lesson.approved_script_id) return reply.code(409).send({ error: 'A aula precisa ter um roteiro aprovado.' });
    const filePath = lesson.modality === 'hibrida' ? lesson.hybrid_video_path : lesson.video_path;
    if (!filePath) return reply.code(409).send({ error: 'Gere o vídeo final antes de aprová-lo.' });
    const root = path.resolve(config.STUDIO_MEDIA_DIR);
    const full = path.resolve(root, filePath);
    if (!full.startsWith(`${root}${path.sep}`)) return reply.code(400).send({ error: 'Caminho de vídeo inválido.' });
    try { await stat(full); } catch { return reply.code(404).send({ error: 'O arquivo de vídeo não foi encontrado no armazenamento.' }); }
    if (lesson.video_approved_at) {
      const previous = await db.query('SELECT id,version,approved_at FROM studio_video_library WHERE lesson_id=$1 ORDER BY version DESC LIMIT 1', [id]);
      if (previous.rows[0]) return { approved: true, alreadyApproved: true, libraryId: previous.rows[0].id, version: previous.rows[0].version, approvedAt: previous.rows[0].approved_at };
    }
    const teacherName = lesson.teacher_name ?? '';
    const versionRows = await db.query('SELECT COALESCE(MAX(version),0)::int AS version FROM studio_video_library WHERE lesson_id=$1', [id]);
    const version = Number(versionRows.rows[0].version) + 1;
    const duration = lesson.modality === 'hibrida' ? Math.round(Number(lesson.heygen_video_duration_seconds ?? 0) * 1000) : lesson.video_duration_ms;
    // Snapshot imutável: novas renderizações podem substituir o arquivo de trabalho, nunca a versão arquivada.
    const archiveRelative = path.join(id, 'library', `video-v${version}.mp4`);
    const archiveFull = path.resolve(root, archiveRelative);
    if (!archiveFull.startsWith(`${root}${path.sep}`)) return reply.code(400).send({ error: 'Destino de biblioteca inválido.' });
    await mkdir(path.dirname(archiveFull), { recursive: true });
    await copyFile(full, archiveFull);
    const result = await db.query(
      `INSERT INTO studio_video_library (lesson_id,version,title,course_name,discipline,teacher_name,modality,file_path,duration_ms,approved_by,approval_note)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) RETURNING id,version,approved_at`,
      [id, version, lesson.topic, lesson.course_name, lesson.discipline, teacherName, lesson.modality, archiveRelative, duration || null, req.currentUser!.id, body.note]);
    await db.query('UPDATE studio_lessons SET video_approved_at=now(), video_approved_by=$2, video_approval_note=$3, updated_at=now() WHERE id=$1', [id, req.currentUser!.id, body.note]);
    await audit(db, { userId: req.currentUser!.id, action: 'studio.video_approved', entity: 'studio_lessons', entityId: id, ip: req.ip,
      details: { libraryId: result.rows[0].id, version, modality: lesson.modality, filePath } });
    return reply.code(201).send({ approved: true, libraryId: result.rows[0].id, version, approvedAt: result.rows[0].approved_at });
  });

  /** Etapa 13: consulta somente os vídeos formalmente aprovados. */
  app.get('/library', produce, async (req) => {
    const query = z.object({ q: z.string().trim().max(200).default(''), course: z.string().trim().max(200).default(''), teacher: z.string().trim().max(200).default(''), modality: z.enum(['avatar','whiteboard','ilustrada','hibrida']).optional(), limit: z.coerce.number().int().min(1).max(100).default(50) }).parse(req.query);
    const { rows } = await db.query(
      `SELECT v.id, v.lesson_id, v.version, v.title, v.course_name, v.discipline, v.teacher_name, v.modality, v.duration_ms, v.approved_at, v.approval_note,
              u.name AS approved_by_name
         FROM studio_video_library v LEFT JOIN users u ON u.id=v.approved_by
        WHERE ($1='' OR to_tsvector('simple', coalesce(v.title,'') || ' ' || coalesce(v.course_name,'') || ' ' || coalesce(v.discipline,'') || ' ' || coalesce(v.teacher_name,'')) @@ plainto_tsquery('simple',$1))
          AND ($2='' OR v.course_name ILIKE '%' || $2 || '%') AND ($3='' OR v.teacher_name ILIKE '%' || $3 || '%') AND ($4::text IS NULL OR v.modality=$4)
        ORDER BY v.approved_at DESC LIMIT $5`, [query.q, query.course, query.teacher, query.modality ?? null, query.limit]);
    return { videos: rows };
  });

  /** Etapa 14: streaming autenticado de uma versão aprovada da biblioteca. */
  app.get('/library/:id/file', produce, async (req, reply) => {
    const { id } = uuid.parse(req.params);
    const { rows } = await db.query('SELECT file_path FROM studio_video_library WHERE id=$1', [id]);
    if (!rows[0]) return reply.code(404).send({ error: 'Vídeo não encontrado na biblioteca.' });
    return sendMediaFile(req, reply, config.STUDIO_MEDIA_DIR, rows[0].file_path, 'video/mp4', 'Arquivo de vídeo indisponível.');
  });

  app.get('/lessons/:id/video', produce, async (req, reply) => {
    const { id } = uuid.parse(req.params);
    const { rows } = await db.query('SELECT video_path FROM studio_lessons WHERE id=$1', [id]);
    if (!rows[0]?.video_path) return reply.code(404).send({ error: 'Vídeo ainda não foi montado.' });
    return sendMediaFile(req, reply, config.STUDIO_MEDIA_DIR, rows[0].video_path, 'video/mp4', 'Arquivo MP4 não encontrado no armazenamento.');
  });

  app.get('/lessons/:id/subtitles', produce, async (req, reply) => {
    const { id } = uuid.parse(req.params);
    const { rows } = await db.query('SELECT subtitles_path FROM studio_lessons WHERE id=$1', [id]);
    if (!rows[0]?.subtitles_path) return reply.code(404).send({ error: 'Legendas ainda não foram geradas.' });
    const root = path.resolve(config.STUDIO_MEDIA_DIR); const full = path.resolve(root, rows[0].subtitles_path);
    if (!full.startsWith(`${root}${path.sep}`)) return reply.code(400).send({ error: 'Caminho de legenda inválido.' });
    try { return reply.type('application/x-subrip; charset=utf-8').header('cache-control','private, no-store').send(await readFile(full, 'utf8')); }
    catch { return reply.code(404).send({ error: 'Arquivo SRT não encontrado no armazenamento.' }); }
  });

  /** Etapa 6: aprovação do professor. Congela a versão; marcações pendentes e contas erradas impedem. */
  // Etapas 15–20: custos, orçamento, backup automático e restauração verificada.
  app.get('/operations/costs', produce, async () => {
    const { rows } = await db.query(
      `WITH ai AS (
         SELECT st.lesson_id, SUM((COALESCE(r.input_tokens,0)*p.input_usd_per_mtok + COALESCE(r.output_tokens,0)*p.output_usd_per_mtok)/1000000)::numeric AS amount
           FROM studio_steps st CROSS JOIN LATERAL unnest(st.ai_request_ids) req_id
           JOIN ai_responses r ON r.request_id=req_id JOIN ai_model_prices p ON p.model=r.model GROUP BY st.lesson_id
       ), tts AS (SELECT lesson_id, SUM(COALESCE(audio_cost_usd,0))::numeric AS amount FROM studio_scenes GROUP BY lesson_id),
       ext AS (SELECT lesson_id, SUM(amount_usd)::numeric AS amount FROM studio_external_costs WHERE lesson_id IS NOT NULL GROUP BY lesson_id)
       SELECT l.id, l.topic, l.course_name, l.discipline, l.modality, l.created_at,
              COALESCE(ai.amount,0)::float8 AS ai_usd, COALESCE(tts.amount,0)::float8 AS tts_usd,
              COALESCE(ext.amount,0)::float8 AS external_usd,
              (COALESCE(ai.amount,0)+COALESCE(tts.amount,0)+COALESCE(ext.amount,0))::float8 AS total_usd
         FROM studio_lessons l LEFT JOIN ai ON ai.lesson_id=l.id LEFT JOIN tts ON tts.lesson_id=l.id LEFT JOIN ext ON ext.lesson_id=l.id
        ORDER BY l.created_at DESC LIMIT 250`);
    const month = await db.query(
      `SELECT (
         COALESCE((SELECT SUM((COALESCE(r.input_tokens,0)*p.input_usd_per_mtok + COALESCE(r.output_tokens,0)*p.output_usd_per_mtok)/1000000)
           FROM studio_lessons l JOIN studio_steps st ON st.lesson_id=l.id CROSS JOIN LATERAL unnest(st.ai_request_ids) req_id
           JOIN ai_responses r ON r.request_id=req_id JOIN ai_model_prices p ON p.model=r.model WHERE l.created_at >= date_trunc('month',now())),0)
         + COALESCE((SELECT SUM(sc.audio_cost_usd) FROM studio_scenes sc JOIN studio_lessons l ON l.id=sc.lesson_id WHERE l.created_at >= date_trunc('month',now())),0)
         + COALESCE((SELECT SUM(amount_usd) FROM studio_external_costs WHERE incurred_at >= date_trunc('month',now())),0)
       )::float8 AS total_usd,
       (SELECT COUNT(*)::int FROM studio_lessons WHERE created_at >= date_trunc('month',now())) AS lessons`);
    const unpriced = await db.query(`SELECT COUNT(DISTINCT r.model)::int AS count FROM studio_steps st CROSS JOIN LATERAL unnest(st.ai_request_ids) req_id JOIN ai_responses r ON r.request_id=req_id LEFT JOIN ai_model_prices p ON p.model=r.model WHERE p.model IS NULL`);
    const byProvider = await db.query(
      `SELECT provider, SUM(amount_usd)::float8 AS amount_usd, SUM(entries)::int AS entries FROM (
         SELECT r.provider, SUM((COALESCE(r.input_tokens,0)*p.input_usd_per_mtok + COALESCE(r.output_tokens,0)*p.output_usd_per_mtok)/1000000)::numeric AS amount_usd, COUNT(*)::int AS entries
           FROM studio_lessons l JOIN studio_steps st ON st.lesson_id=l.id CROSS JOIN LATERAL unnest(st.ai_request_ids) req_id
           JOIN ai_responses r ON r.request_id=req_id JOIN ai_model_prices p ON p.model=r.model
          WHERE l.created_at >= date_trunc('month',now()) GROUP BY r.provider
         UNION ALL
         SELECT 'gemini' AS provider, SUM(sc.audio_cost_usd)::numeric AS amount_usd, COUNT(*)::int AS entries
           FROM studio_scenes sc JOIN studio_lessons l ON l.id=sc.lesson_id
          WHERE l.created_at >= date_trunc('month',now()) AND sc.audio_cost_usd IS NOT NULL HAVING COUNT(*) > 0
         UNION ALL
         SELECT provider, SUM(amount_usd)::numeric AS amount_usd, COUNT(*)::int AS entries
           FROM studio_external_costs WHERE incurred_at >= date_trunc('month',now()) GROUP BY provider
       ) costs GROUP BY provider ORDER BY provider`);
    return { lessons: rows, month: month.rows[0], unpricedModels: Number(unpriced.rows[0]?.count ?? 0), byProvider: byProvider.rows };
  });

  app.get('/operations/external-costs', produce, async () => {
    const { rows } = await db.query(
      `SELECT c.id,c.lesson_id,c.provider,c.service,c.amount_usd::float8 AS amount_usd,c.quantity,c.reference,c.notes,c.incurred_at,c.created_at,
              l.topic AS lesson_topic,u.name AS created_by_name
         FROM studio_external_costs c LEFT JOIN studio_lessons l ON l.id=c.lesson_id LEFT JOIN users u ON u.id=c.created_by
        ORDER BY c.incurred_at DESC LIMIT 200`);
    return { entries: rows };
  });

  app.post('/operations/external-costs', { preHandler: app.requirePermission('ai.manage') }, async (req, reply) => {
    const body = z.object({
      lesson_id: z.string().uuid().nullable().default(null),
      provider: z.enum(['openai','gemini','anthropic','heygen','elevenlabs','cloudflare','other']),
      service: z.string().trim().min(2).max(160), amount_usd: z.number().min(0).max(10_000_000),
      quantity: z.number().positive().max(1_000_000).default(1), reference: txt(200).default(''),
      notes: txt(2000).default(''), incurred_at: z.string().datetime().optional(),
    }).parse(req.body);
    const saved = await db.query(
      `INSERT INTO studio_external_costs (lesson_id,provider,service,amount_usd,quantity,reference,notes,incurred_at,created_by)
       VALUES ($1,$2,$3,$4,$5,$6,$7,COALESCE($8::timestamptz,now()),$9)
       RETURNING id,lesson_id,provider,service,amount_usd::float8 AS amount_usd,quantity,reference,notes,incurred_at,created_at`,
      [body.lesson_id,body.provider,body.service,body.amount_usd,body.quantity,body.reference,body.notes,body.incurred_at ?? null,req.currentUser!.id]);
    await audit(db,{userId:req.currentUser!.id,action:'studio.external_cost_recorded',entity:'studio_external_costs',entityId:saved.rows[0].id,ip:req.ip,details:{provider:body.provider,service:body.service,amountUsd:body.amount_usd,lessonId:body.lesson_id}});
    return reply.code(201).send({entry:saved.rows[0]});
  });

  app.get('/operations/budget', produce, async () => {
    const { rows } = await db.query('SELECT monthly_limit_usd::float8 AS monthly_limit_usd, per_lesson_limit_usd::float8 AS per_lesson_limit_usd, updated_at FROM studio_cost_budgets WHERE id=1');
    return { budget: rows[0] ?? { monthly_limit_usd: null, per_lesson_limit_usd: null } };
  });

  app.put('/operations/budget', { preHandler: app.requirePermission('ai.manage') }, async (req) => {
    const b = z.object({ monthly_limit_usd: z.number().min(0).max(1_000_000).nullable(), per_lesson_limit_usd: z.number().min(0).max(100_000).nullable() }).parse(req.body);
    await db.query(`INSERT INTO studio_cost_budgets (id,monthly_limit_usd,per_lesson_limit_usd,updated_by,updated_at) VALUES (1,$1,$2,$3,now())
      ON CONFLICT (id) DO UPDATE SET monthly_limit_usd=EXCLUDED.monthly_limit_usd,per_lesson_limit_usd=EXCLUDED.per_lesson_limit_usd,updated_by=EXCLUDED.updated_by,updated_at=now()`,
      [b.monthly_limit_usd,b.per_lesson_limit_usd,req.currentUser!.id]);
    await audit(db,{userId:req.currentUser!.id,action:'studio.budget_updated',entity:'studio_cost_budgets',ip:req.ip,details:b});
    return { saved: true, budget: b };
  });

  app.get('/operations/storage', produce, async () => {
    const mediaRoot = path.resolve(config.STUDIO_MEDIA_DIR);
    const backupRoot = path.resolve(config.STUDIO_MEDIA_BACKUP_DIR);
    const [media, backups, fs, history] = await Promise.all([
      scanDirectory(mediaRoot), scanDirectory(backupRoot), statfs(mediaRoot).catch(() => statfs(path.dirname(mediaRoot)).catch(() => null)),
      db.query('SELECT id,folder_name,file_count,size_bytes::float8 AS size_bytes,manifest_sha256,status,error,backup_type,created_at FROM studio_media_backups ORDER BY created_at DESC LIMIT 30'),
    ]);
    return { media, backups, freeBytes: fs ? Number(fs.bavail) * Number(fs.bsize) : null, backupDirectory: backupRoot, mediaDirectory: mediaRoot, history: history.rows,
      schedule: { intervalHours: config.STUDIO_MEDIA_BACKUP_INTERVAL_HOURS, keepAutomatic: config.STUDIO_MEDIA_BACKUP_KEEP } };
  });

  app.post('/operations/storage/backup', { preHandler: app.requirePermission('backup.manage') }, async (req, reply) => {
    try {
      const backup = await createStudioMediaBackup(db, config, { kind: 'manual', userId: req.currentUser!.id });
      return reply.code(201).send({ backup });
    } catch (error) { return reply.code(409).send({ error: (error as Error).message }); }
  });

  app.post('/operations/storage/:id/verify', { preHandler: app.requirePermission('backup.manage') }, async (req, reply) => {
    const { id } = uuid.parse(req.params);
    const { rows } = await db.query('SELECT folder_name,manifest_sha256,status,file_count,size_bytes::float8 AS size_bytes FROM studio_media_backups WHERE id=$1',[id]);
    if (!rows[0] || rows[0].status !== 'completed') return reply.code(404).send({ error: 'Backup concluído não encontrado.' });
    try {
      const result = await verifyStudioMediaBackup(config, rows[0].folder_name, rows[0].manifest_sha256);
      if (result.files !== Number(rows[0].file_count) || result.bytes !== Number(rows[0].size_bytes)) throw new Error('A quantidade ou o tamanho dos arquivos não confere com o registro do backup.');
      await audit(db,{userId:req.currentUser!.id,action:'studio.media_backup_verified',entity:'studio_media_backups',entityId:id,ip:req.ip,details:result});
      return { verified: true, ...result };
    } catch (error) { await audit(db,{userId:req.currentUser!.id,action:'studio.media_backup_verification_failed',entity:'studio_media_backups',entityId:id,ip:req.ip,details:{error:(error as Error).message}}); return reply.code(409).send({ error: (error as Error).message }); }
  });

  app.post('/operations/storage/restore', { preHandler: app.requirePermission('backup.manage') }, async (req, reply) => {
    const body = z.object({ backup_id: z.string().uuid(), confirmation: z.literal('RESTAURAR') }).parse(req.body);
    try {
      const result = await restoreStudioMediaBackup(db, config, { backupId: body.backup_id, userId: req.currentUser!.id, ip: req.ip });
      return { restored: true, ...result };
    } catch (error) { return reply.code(409).send({ error: (error as Error).message }); }
  });

  app.post('/lessons/:id/approve', { preHandler: app.requirePermission('studio.approve') }, async (req, reply) => {
    const { id } = uuid.parse(req.params);
    const b = z.object({ version: z.number().int().positive(), note: txt(2000).default('') }).parse(req.body);
    const cur = await loadLesson(id);
    if (!cur) return reply.code(404).send({ error: 'Aula não encontrada.' });
    if (cur.status !== 'aguardando_aprovacao') return reply.code(409).send({ error: 'Esta aula não está aguardando aprovação.' });
    const s = (await db.query('SELECT * FROM studio_scripts WHERE lesson_id = $1 ORDER BY version DESC LIMIT 1', [id])).rows[0];
    if (!s || s.version !== b.version) return reply.code(409).send({ error: 'Aprove a versão mais recente do roteiro (recarregue a página).' });
    if (s.checks.blocking?.length) return reply.code(409).send({ error: `O roteiro ainda não pode ser aprovado: ${s.checks.blocking.join(' ')}` });
    const review = (await db.query(`SELECT output FROM studio_steps WHERE lesson_id = $1 AND step = 5 AND status = 'concluida'`, [id])).rows[0]?.output;
    const high = ((review?.problemas ?? []) as { gravidade: string }[]).filter((p) => p.gravidade === 'alta').length;
    if (high && b.note.trim().length < 10) {
      return reply.code(409).send({ error: `A revisão por IA apontou ${high} problema(s) de gravidade alta. Para aprovar, escreva no campo de observação o que foi verificado (mínimo 10 caracteres).` });
    }
    await db.query(`UPDATE studio_scripts SET approved_by = $2, approved_at = now(), approval_note = $3 WHERE id = $1`, [s.id, req.currentUser!.id, b.note]);
    await db.query(`UPDATE studio_lessons SET status = 'roteiro_aprovado', approved_script_id = $2, updated_at = now() WHERE id = $1`, [id, s.id]);
    await db.query(`UPDATE studio_steps SET status = 'concluida', output = $2, finished_at = now() WHERE lesson_id = $1 AND step = 6`,
      [id, JSON.stringify({ version: s.version, approvedBy: req.currentUser!.id, note: b.note })]);
    await audit(db, { userId: req.currentUser!.id, action: 'studio.script_approved', entity: 'studio_lessons', entityId: id, ip: req.ip, details: { version: s.version, highIssues: high } });
    return { ok: true };
  });
};
