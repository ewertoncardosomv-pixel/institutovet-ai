/**
 * Agente central do Studio. Conduz as etapas de uma aula em segundo plano, grava cada uma
 * (estado, IA usada, pedidos ao histórico, resultado) e retoma da etapa que falhou.
 * Semana 1: etapas 1 a 6 (até a aprovação do roteiro pelo professor).
 */
import { z } from 'zod';
import type { Db } from '../lib/db.js';
import type { ProviderRegistry } from '../ai/registry.js';
import { runSingleRequest } from '../ai/single.js';
import { canResearch } from '../ai/research.js';
import { describeProviderError, type WebSource } from '../ai/types.js';
import { indexSources, type IndexedSource } from '../trends/research.js';
import { FormatError, parseWith, planSchema, scriptSchema, scriptToText, type LessonPlan, type LessonScript } from './script.js';
import { checkScript } from './checks.js';
import {
  PLAN_SYSTEM, RESEARCH_SYSTEM, REVIEW_SYSTEM, SCRIPT_SYSTEM, fixPrompt, planPrompt, researchPrompt, reviewPrompt, scriptPrompt,
  teacherSourceCodes, type LessonBrief,
} from './prompts.js';

export const STEPS = [
  { step: 1, name: 'Recebimento do tema', active: true },
  { step: 2, name: 'Pesquisa e organização científica', active: true, choice: 'pesquisa' },
  { step: 3, name: 'Plano de aula', active: true, choice: 'plano' },
  { step: 4, name: 'Roteiro completo', active: true, choice: 'roteiro' },
  { step: 5, name: 'Revisão técnica por IA', active: true, choice: 'revisao' },
  { step: 6, name: 'Aprovação do professor', active: true },
  { step: 7, name: 'Divisão do roteiro em cenas', active: true },
  { step: 8, name: 'Narração por cena (Gemini TTS)', active: true },
  { step: 9, name: 'Slides e esquemas vetoriais', active: true },
  { step: 10, name: 'Avatar do professor (HeyGen)', active: true },
  { step: 11, name: 'Sincronização', active: true },
  { step: 12, name: 'Montagem do vídeo', active: true },
  { step: 13, name: 'Legendas', active: true },
  { step: 14, name: 'Exportação em MP4', active: true },
  { step: 15, name: 'Biblioteca', active: true },
] as const;

export const AI_STEPS = ['pesquisa', 'plano', 'roteiro', 'revisao'] as const;
export type AiChoices = Record<(typeof AI_STEPS)[number], string>;
/** Sugestão de divisão (o professor pode trocar na tela): Claude pesquisa e revisa, ChatGPT organiza e escreve. */
export const DEFAULT_CHOICES: AiChoices = { pesquisa: 'anthropic', plano: 'openai', roteiro: 'openai', revisao: 'anthropic' };

export const reviewSchema = z.object({
  resumo: z.string().trim().max(3000).default(''),
  problemas: z.array(z.object({
    trecho: z.string().trim().max(30).default(''),
    gravidade: z.enum(['alta', 'media', 'baixa']),
    tipo: z.string().trim().max(30).default('conteudo'),
    descricao: z.string().trim().max(2000),
    sugestao: z.string().trim().max(2000).default(''),
  })).max(100).default([]),
});
export type ScriptReview = z.infer<typeof reviewSchema>;

interface ResearchOutput { text: string; sources: IndexedSource[]; provider: string }

class StepError extends Error {}

export class StudioRunner {
  private running = new Map<string, Promise<void>>();

  constructor(private db: Db, private providers: ProviderRegistry, private log: (m: string) => void = () => {}) {}

  isRunning(lessonId: string) { return this.running.has(lessonId); }
  async idle() { while (this.running.size) await Promise.allSettled([...this.running.values()]); }

  /** Marca como falha as aulas que estavam produzindo quando o sistema foi desligado. */
  async recoverInterrupted() {
    await this.db.query(`UPDATE studio_steps SET status = 'falhou', error = 'Interrompida: o sistema foi desligado durante a etapa.', finished_at = now() WHERE status = 'executando'`);
    await this.db.query(`UPDATE studio_lessons SET status = 'falhou', error = 'Interrompida: o sistema foi desligado. Clique em "Continuar produção".', updated_at = now() WHERE status = 'produzindo'`);
  }

  start(lessonId: string, userId: string): void {
    if (this.running.has(lessonId)) return;
    const p = this.run(lessonId, userId)
      .catch((err) => this.log(`[studio] erro inesperado na aula ${lessonId}: ${(err as Error).message}`))
      .finally(() => this.running.delete(lessonId));
    this.running.set(lessonId, p);
  }

  private async brief(lessonId: string): Promise<LessonBrief & { ai_choices: AiChoices }> {
    const { rows } = await this.db.query(
      `SELECT l.*, t.name AS teacher_name, t.specialty AS teacher_specialty FROM studio_lessons l
         LEFT JOIN studio_teachers t ON t.id = l.teacher_id WHERE l.id = $1`, [lessonId]);
    if (!rows[0]) throw new StepError('Aula não encontrada.');
    return rows[0];
  }

  private async stepOutput<T>(lessonId: string, step: number): Promise<T | null> {
    const { rows } = await this.db.query(`SELECT output FROM studio_steps WHERE lesson_id = $1 AND step = $2 AND status = 'concluida'`, [lessonId, step]);
    return (rows[0]?.output as T) ?? null;
  }

  private async begin(lessonId: string, step: number, provider: string | null) {
    await this.db.query(
      `INSERT INTO studio_steps (lesson_id, step, status, provider) VALUES ($1, $2, 'executando', $3)
       ON CONFLICT (lesson_id, step) DO UPDATE SET status = 'executando', provider = $3, error = NULL, output = NULL,
              ai_request_ids = '{}', started_at = now(), finished_at = NULL`, [lessonId, step, provider]);
  }
  private async finish(lessonId: string, step: number, output: unknown, requestIds: string[], status: 'concluida' | 'aguardando' = 'concluida') {
    await this.db.query(
      `UPDATE studio_steps SET status = $3, output = $4, ai_request_ids = ai_request_ids || $5::uuid[], finished_at = CASE WHEN $3 = 'concluida' THEN now() END
        WHERE lesson_id = $1 AND step = $2`, [lessonId, step, status, JSON.stringify(output), requestIds]);
  }
  private async fail(lessonId: string, step: number, error: string, requestIds: string[] = []) {
    await this.db.query(`UPDATE studio_steps SET status = 'falhou', error = $3, ai_request_ids = ai_request_ids || $4::uuid[], finished_at = now() WHERE lesson_id = $1 AND step = $2`, [lessonId, step, error, requestIds]);
    await this.db.query(`UPDATE studio_lessons SET status = 'falhou', error = $2, updated_at = now() WHERE id = $1`, [lessonId, error]);
  }

  private provider(id: string, stepName: string) {
    const p = this.providers.get(id);
    if (!p?.isConfigured()) throw new StepError(`A IA escolhida para "${stepName}" (${id}) não está configurada. Escolha outra na aula e continue.`);
    return p;
  }

  /** Pede JSON a uma IA; se vier fora do formato, pede UMA correção à mesma IA. */
  private async askJson<T>(providerId: string, stepName: string, schema: z.ZodType<T>, system: string, prompt: string, userId: string, title: string, maxOutputTokens: number) {
    const provider = this.provider(providerId, stepName);
    const ids: string[] = [];
    const first = await runSingleRequest(this.db, provider, { userId, system, prompt, title, maxOutputTokens });
    ids.push(first.requestId);
    if (first.status === 'failed' || !first.text) throw Object.assign(new StepError(first.error ?? 'A IA não respondeu.'), { ids });
    try {
      return { data: parseWith(schema, first.text), ids };
    } catch (e) {
      if (!(e instanceof FormatError)) throw e;
      const second = await runSingleRequest(this.db, provider, { userId, system, prompt: fixPrompt(first.text, e.message), title: `${title} (correção de formato)`, maxOutputTokens });
      ids.push(second.requestId);
      if (second.status === 'failed' || !second.text) throw Object.assign(new StepError(second.error ?? 'A IA não respondeu.'), { ids });
      try { return { data: parseWith(schema, second.text), ids }; }
      catch (e2) { throw Object.assign(new StepError(`${provider.label} devolveu o resultado fora do formato duas vezes (${(e2 as Error).message}).`), { ids }); }
    }
  }

  private async research(lessonId: string, b: LessonBrief, providerId: string, userId: string): Promise<{ out: ResearchOutput; ids: string[] }> {
    const provider = this.providers.get(providerId);
    if (!canResearch(provider)) throw new StepError(`A IA escolhida para a pesquisa (${providerId}) não está configurada ou não tem busca na internet. Escolha outra e continue.`);
    const { rows } = await this.db.query<{ id: string }>(
      `INSERT INTO ai_requests (user_id, mode, title, system_prompt, prompt, status) VALUES ($1, 'research', $2, $3, $4, 'running') RETURNING id`,
      [userId, `Studio: pesquisa — ${b.topic}`.slice(0, 300), RESEARCH_SYSTEM, researchPrompt(b)]);
    const requestId = rows[0]!.id;
    const started = Date.now();
    try {
      const res = await provider.research({ system: RESEARCH_SYSTEM, prompt: researchPrompt(b), maxOutputTokens: 7000, maxSearches: 8 });
      await this.db.query(
        `INSERT INTO ai_responses (request_id, provider, model, role, task, output, sources, queries, input_tokens, output_tokens, latency_ms)
         VALUES ($1, $2, $3, 'contribution', 'Pesquisa para videoaula', $4, $5, $6, $7, $8, $9)`,
        [requestId, provider.id, res.model, res.text, JSON.stringify(res.sources), res.queries, res.inputTokens, res.outputTokens, Date.now() - started]);
      await this.db.query(`UPDATE ai_requests SET status = 'completed', finished_at = now() WHERE id = $1`, [requestId]);
      if (!res.sources.length) throw Object.assign(new StepError(`${provider.label} respondeu sem apontar nenhuma fonte da internet; a pesquisa não foi aceita. Tente de novo ou escolha outra IA.`), { ids: [requestId] });
      const idx = indexSources([{ provider: provider.id, text: res.text, sources: res.sources as WebSource[] }]);
      return { out: { text: idx.texts[0]!.text, sources: idx.sources, provider: provider.id }, ids: [requestId] };
    } catch (err) {
      if (err instanceof StepError) throw err;
      const error = describeProviderError(provider.label, err);
      await this.db.query(`INSERT INTO ai_responses (request_id, provider, model, role, task, error, latency_ms) VALUES ($1, $2, $3, 'contribution', 'Pesquisa para videoaula', $4, $5)`,
        [requestId, provider.id, provider.defaultModel, error, Date.now() - started]);
      await this.db.query(`UPDATE ai_requests SET status = 'failed', finished_at = now() WHERE id = $1`, [requestId]);
      throw Object.assign(new StepError(error), { ids: [requestId] });
    }
  }

  private async run(lessonId: string, userId: string): Promise<void> {
    await this.db.query(`UPDATE studio_lessons SET status = 'produzindo', error = NULL, updated_at = now() WHERE id = $1`, [lessonId]);
    let current = 1;
    try {
      const b = await this.brief(lessonId);
      const choices = { ...DEFAULT_CHOICES, ...b.ai_choices };

      // 1) Recebimento
      current = 1;
      if (!(await this.stepOutput(lessonId, 1))) {
        await this.begin(lessonId, 1, null);
        await this.finish(lessonId, 1, { tema: b.topic, duracao: b.duration_min, modalidade: b.modality, referencias_professor: teacherSourceCodes(b) }, []);
      }

      // 2) Pesquisa
      current = 2;
      let research = await this.stepOutput<ResearchOutput>(lessonId, 2);
      if (!research) {
        await this.begin(lessonId, 2, choices.pesquisa);
        const r = await this.research(lessonId, b, choices.pesquisa, userId);
        research = r.out;
        await this.finish(lessonId, 2, research, r.ids);
      }
      const researchText = `${research.text}\n\nFontes:\n${research.sources.map((s) => `${s.id}. ${s.title} — ${s.url}`).join('\n')}`;

      // 3) Plano
      current = 3;
      let plan = await this.stepOutput<LessonPlan>(lessonId, 3);
      if (!plan) {
        await this.begin(lessonId, 3, choices.plano);
        const r = await this.askJson(choices.plano, 'Plano de aula', planSchema, PLAN_SYSTEM, planPrompt(b, researchText), userId, `Studio: plano — ${b.topic}`, 4000);
        plan = r.data;
        await this.finish(lessonId, 3, plan, r.ids);
      }

      // 4) Roteiro (versão 1, vinda da IA) + conferência automática
      current = 4;
      let scriptRow = (await this.db.query(`SELECT * FROM studio_scripts WHERE lesson_id = $1 ORDER BY version DESC LIMIT 1`, [lessonId])).rows[0];
      if (!(await this.stepOutput(lessonId, 4)) || !scriptRow) {
        await this.begin(lessonId, 4, choices.roteiro);
        const tokens = Math.min(32000, 2500 + b.duration_min * 600);
        const r = await this.askJson(choices.roteiro, 'Roteiro', scriptSchema, SCRIPT_SYSTEM, scriptPrompt(b, plan, researchText), userId, `Studio: roteiro — ${b.topic}`, tokens);
        const valid = new Set([...research.sources.map((s) => s.id), ...teacherSourceCodes(b)]);
        const checks = checkScript(r.data, valid, b.duration_min);
        const version = ((await this.db.query(`SELECT COALESCE(max(version), 0) + 1 AS v FROM studio_scripts WHERE lesson_id = $1`, [lessonId])).rows[0].v);
        scriptRow = (await this.db.query(
          `INSERT INTO studio_scripts (lesson_id, version, content, origin, checks, created_by) VALUES ($1, $2, $3, 'ia', $4, $5) RETURNING *`,
          [lessonId, version, JSON.stringify(r.data), JSON.stringify(checks), userId])).rows[0];
        await this.finish(lessonId, 4, { scriptId: scriptRow.id, version }, r.ids);
      }

      // 5) Revisão técnica pela IA (sobre a versão gerada)
      current = 5;
      if (!(await this.stepOutput(lessonId, 5))) {
        await this.begin(lessonId, 5, choices.revisao);
        const script = scriptRow.content as LessonScript;
        const r = await this.askJson(choices.revisao, 'Revisão técnica', reviewSchema, REVIEW_SYSTEM, reviewPrompt(b, scriptToText(script), researchText), userId, `Studio: revisão — ${b.topic}`, 6000);
        await this.finish(lessonId, 5, { scriptVersion: scriptRow.version, ...r.data }, r.ids);
      }

      // 6) Aguarda o professor
      current = 6;
      await this.begin(lessonId, 6, null);
      await this.finish(lessonId, 6, null, [], 'aguardando');
      await this.db.query(`UPDATE studio_lessons SET status = 'aguardando_aprovacao', error = NULL, updated_at = now() WHERE id = $1`, [lessonId]);
    } catch (err) {
      const ids = (err as { ids?: string[] }).ids ?? [];
      const msg = err instanceof StepError ? err.message : `Erro inesperado: ${(err as Error).message}`;
      await this.fail(lessonId, current, msg, ids);
    }
  }
}
