/**
 * Linha de produção em sequência: cada etapa recebe o resultado das anteriores.
 * (Diferente do modo colaborativo, em que as IAs trabalham ao mesmo tempo.)
 *
 * - Cada etapa tem uma IA escolhida. Se ela falhar, outra IA configurada tenta UMA vez (substituta).
 * - Se uma etapa falhar mesmo com a substituta, a linha para: as etapas seguintes dependem dela.
 * - Tudo é gravado no histórico (ai_requests mode='pipeline' + ai_responses por etapa).
 */
import type { Db } from '../lib/db.js';
import type { ProviderRegistry } from './registry.js';
import { describeProviderError, type AIProvider } from './types.js';
import { audit } from '../lib/audit.js';

export type StepRole = 'contribution' | 'review' | 'final';

export interface PipelineStep {
  key: string;
  label: string;
  role: StepRole;
  maxOutputTokens: number;
  system: string;
  /** Monta o pedido da etapa a partir dos campos do formulário e das saídas das etapas anteriores. */
  prompt: (ctx: { inputs: Record<string, string>; outputs: Record<string, string> }) => string;
}

export interface PipelineRun {
  requestId: string;
  userId: string;
  inputs: Record<string, string>;
  steps: PipelineStep[];
  /** IA escolhida para cada etapa (chave da etapa → id da IA). */
  assignment: Record<string, string>;
  /** Chamado ao final com a saída da última etapa (ex.: criar o rascunho na Central de Conteúdo). */
  onComplete?: (finalText: string) => Promise<void>;
}

export class PipelineRunner {
  private running = new Set<Promise<void>>();

  constructor(private db: Db, private providers: ProviderRegistry, private log: (m: string) => void = () => {}) {}

  start(run: PipelineRun): void {
    const p = this.run(run)
      .catch((err) => this.log(`[linha] erro inesperado em ${run.requestId}: ${(err as Error).message}`))
      .finally(() => this.running.delete(p));
    this.running.add(p);
  }

  async idle(): Promise<void> {
    while (this.running.size) await Promise.allSettled([...this.running]);
  }

  async run(run: PipelineRun): Promise<void> {
    const outputs: Record<string, string> = {};
    try {
      for (const step of run.steps) {
        await this.db.query('UPDATE ai_requests SET phase = $2 WHERE id = $1', [run.requestId, step.key]);
        const chosen = this.providers.get(run.assignment[step.key] ?? '');
        const candidates = [chosen, ...[...this.providers.values()].filter((p) => p !== chosen)]
          .filter((p): p is AIProvider => !!p && p.isConfigured())
          .slice(0, 2); // a escolhida + uma substituta
        if (candidates.length === 0) throw new Error(`Nenhuma IA configurada para a etapa "${step.label}".`);

        const prompt = step.prompt({ inputs: run.inputs, outputs });
        let text: string | null = null;
        for (const [i, provider] of candidates.entries()) {
          text = await this.call(run.requestId, provider, step, prompt, i > 0);
          if (text !== null) break;
        }
        if (text === null) throw new Error(`A etapa "${step.label}" falhou (inclusive com a IA substituta). Veja os erros abaixo.`);
        outputs[step.key] = text;
      }

      const finalText = outputs[run.steps.at(-1)!.key]!;
      await this.db.query(
        `UPDATE ai_requests SET status = 'completed', phase = 'done', final_output = $2, finished_at = now() WHERE id = $1`,
        [run.requestId, finalText],
      );
      if (run.onComplete) {
        try {
          await run.onComplete(finalText);
        } catch (err) {
          // O texto já está salvo no histórico; registra o problema sem perder o trabalho das IAs.
          await this.db.query('UPDATE ai_requests SET error = $2 WHERE id = $1', [run.requestId, `Concluída, mas não foi possível criar o rascunho: ${(err as Error).message}`]);
        }
      }
      await audit(this.db, { userId: run.userId, action: 'ai.pipeline_finished', entity: 'ai_request', entityId: run.requestId, details: { status: 'completed' } });
    } catch (err) {
      const message = (err as Error).message;
      await this.db.query(`UPDATE ai_requests SET status = 'failed', error = $2, finished_at = now() WHERE id = $1`, [run.requestId, message]);
      await audit(this.db, { userId: run.userId, action: 'ai.pipeline_finished', entity: 'ai_request', entityId: run.requestId, details: { status: 'failed', error: message } });
    }
  }

  private async call(requestId: string, provider: AIProvider, step: PipelineStep, prompt: string, substitute: boolean): Promise<string | null> {
    const started = Date.now();
    const task = substitute ? `${step.label} (IA substituta)` : step.label;
    try {
      const res = await provider.generate({ system: step.system, prompt, maxOutputTokens: step.maxOutputTokens });
      await this.db.query(
        `INSERT INTO ai_responses (request_id, provider, model, role, task, output, input_tokens, output_tokens, latency_ms)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
        [requestId, provider.id, res.model, step.role, task, res.text, res.inputTokens, res.outputTokens, Date.now() - started],
      );
      return res.text.trim() ? res.text : null;
    } catch (err) {
      await this.db.query(
        `INSERT INTO ai_responses (request_id, provider, model, role, task, error, latency_ms) VALUES ($1, $2, $3, $4, $5, $6, $7)`,
        [requestId, provider.id, provider.defaultModel, step.role, task, describeProviderError(provider.label, err), Date.now() - started],
      );
      return null;
    }
  }
}
