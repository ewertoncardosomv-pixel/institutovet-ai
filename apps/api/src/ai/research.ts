/**
 * Pesquisa com busca na internet: as IAs escolhidas pesquisam AO MESMO TEMPO, cada uma com a
 * ferramenta oficial de busca do seu fornecedor; depois uma IA consolida (sem busca) num relatório.
 *
 * - IA que falhar na pesquisa fica de fora (com aviso); se todas falharem, a pesquisa falha.
 * - Se a consolidação falhar ou vier fora do formato, outra IA configurada tenta UMA vez.
 * - Tudo é gravado no histórico (ai_requests mode='research', ai_responses com as fontes de cada IA).
 */
import type { Db } from '../lib/db.js';
import type { ProviderRegistry } from './registry.js';
import { describeProviderError, type AIProvider } from './types.js';
import { audit } from '../lib/audit.js';
import {
  consolidatorPrompt, consolidatorSystem, indexSources, parseReport, reportToMarkdown,
  researcherPrompt, researcherSystem, ReportFormatError, type TrendInputs,
} from '../trends/research.js';

export interface ResearchRun {
  requestId: string;
  userId: string;
  title: string;
  inputs: TrendInputs;
  researchers: string[];
  consolidator: string;
}

export function canResearch(p: AIProvider | undefined): p is AIProvider & Required<Pick<AIProvider, 'research'>> {
  return !!p && p.isConfigured() && typeof p.research === 'function';
}

export class ResearchRunner {
  private running = new Set<Promise<void>>();

  constructor(private db: Db, private providers: ProviderRegistry, private log: (m: string) => void = () => {}) {}

  start(run: ResearchRun): void {
    const p = this.run(run)
      .catch((err) => this.log(`[pesquisa] erro inesperado em ${run.requestId}: ${(err as Error).message}`))
      .finally(() => this.running.delete(p));
    this.running.add(p);
  }

  async idle(): Promise<void> {
    while (this.running.size) await Promise.allSettled([...this.running]);
  }

  async run(run: ResearchRun): Promise<void> {
    try {
      // 1) Pesquisa em paralelo.
      await this.phase(run.requestId, 'pesquisa');
      const warnings: string[] = [];
      const results = await Promise.all(run.researchers.map(async (id) => {
        const provider = this.providers.get(id);
        if (!canResearch(provider)) {
          warnings.push(`${provider?.label ?? id} não pôde pesquisar (sem chave ou sem busca na internet).`);
          return null;
        }
        const started = Date.now();
        try {
          const res = await provider.research({ system: researcherSystem(), prompt: researcherPrompt(run.inputs), maxOutputTokens: 6000, maxSearches: 6 });
          await this.db.query(
            `INSERT INTO ai_responses (request_id, provider, model, role, task, output, sources, queries, input_tokens, output_tokens, latency_ms)
             VALUES ($1, $2, $3, 'contribution', 'Pesquisa na internet', $4, $5, $6, $7, $8, $9)`,
            [run.requestId, provider.id, res.model, res.text, JSON.stringify(res.sources), res.queries, res.inputTokens, res.outputTokens, Date.now() - started],
          );
          if (res.sources.length === 0) {
            warnings.push(`${provider.label} respondeu sem apontar nenhuma página da internet; a resposta dela não foi usada.`);
            return null;
          }
          return { provider: provider.id, label: provider.label, text: res.text, sources: res.sources };
        } catch (err) {
          const error = describeProviderError(provider.label, err);
          await this.db.query(
            `INSERT INTO ai_responses (request_id, provider, model, role, task, error, latency_ms)
             VALUES ($1, $2, $3, 'contribution', 'Pesquisa na internet', $4, $5)`,
            [run.requestId, provider.id, provider.defaultModel, error, Date.now() - started],
          );
          warnings.push(`${provider.label} não concluiu a pesquisa: ${error}`);
          return null;
        }
      }));
      const ok = results.filter((r): r is NonNullable<typeof r> => r !== null);
      if (ok.length === 0) throw new Error('Nenhuma IA concluiu a pesquisa com fontes da internet. Veja os erros abaixo.');

      const { sources, texts } = indexSources(ok);
      const labelOf = new Map(ok.map((r) => [r.provider, r.label]));

      // 2) Consolidação (sem busca), com uma IA substituta se necessário.
      await this.phase(run.requestId, 'consolidacao');
      const chosen = this.providers.get(run.consolidator);
      const candidates = [chosen, ...[...this.providers.values()].filter((p) => p !== chosen)]
        .filter((p): p is AIProvider => !!p && p.isConfigured())
        .slice(0, 2);
      const prompt = consolidatorPrompt(run.inputs, texts.map((t) => ({ label: labelOf.get(t.provider) ?? t.provider, text: t.text })), sources);
      let lastError = 'Nenhuma IA configurada para consolidar.';
      for (const [i, provider] of candidates.entries()) {
        const task = i > 0 ? 'Consolidação (IA substituta)' : 'Consolidação';
        const started = Date.now();
        try {
          const res = await provider.generate({ system: consolidatorSystem(), prompt, maxOutputTokens: 8000 });
          await this.db.query(
            `INSERT INTO ai_responses (request_id, provider, model, role, task, output, input_tokens, output_tokens, latency_ms)
             VALUES ($1, $2, $3, 'final', $4, $5, $6, $7, $8)`,
            [run.requestId, provider.id, res.model, task, res.text, res.inputTokens, res.outputTokens, Date.now() - started],
          );
          const report = parseReport(res.text, sources, warnings);
          const labels = Object.fromEntries([...this.providers.values()].map((p) => [p.id, p.label]));
          await this.db.query(
            `UPDATE ai_requests SET status = 'completed', phase = 'done', report = $2, final_output = $3, finished_at = now() WHERE id = $1`,
            [run.requestId, JSON.stringify(report), reportToMarkdown(run.title, report, labels)],
          );
          await audit(this.db, { userId: run.userId, action: 'ai.research_finished', entity: 'ai_request', entityId: run.requestId, details: { status: 'completed', trends: report.tendencias.length, sources: sources.length } });
          return;
        } catch (err) {
          const isFormat = err instanceof ReportFormatError;
          lastError = isFormat ? `${provider.label}: ${(err as Error).message}` : describeProviderError(provider.label, err);
          if (!isFormat) {
            await this.db.query(
              `INSERT INTO ai_responses (request_id, provider, model, role, task, error, latency_ms) VALUES ($1, $2, $3, 'final', $4, $5, $6)`,
              [run.requestId, provider.id, provider.defaultModel, task, lastError, Date.now() - started],
            );
          }
        }
      }
      throw new Error(`A consolidação falhou: ${lastError} As pesquisas de cada IA continuam disponíveis abaixo.`);
    } catch (err) {
      const message = (err as Error).message;
      await this.db.query(`UPDATE ai_requests SET status = 'failed', error = $2, finished_at = now() WHERE id = $1`, [run.requestId, message]);
      await audit(this.db, { userId: run.userId, action: 'ai.research_finished', entity: 'ai_request', entityId: run.requestId, details: { status: 'failed', error: message } });
    }
  }

  private async phase(id: string, phase: string): Promise<void> {
    await this.db.query('UPDATE ai_requests SET phase = $2 WHERE id = $1', [id, phase]);
  }
}
