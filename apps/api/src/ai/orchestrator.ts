/**
 * Agente diretor — modo colaborativo.
 *
 * Fluxo de uma solicitação colaborativa:
 *   1. PLANEJAMENTO  — o diretor lê o pedido, escolhe as IAs participantes e escreve a tarefa de cada uma.
 *   2. EXECUÇÃO      — cada participante faz a sua parte (em paralelo).
 *   3. REVISÃO       — cada participante avalia o trabalho dos outros (revisão cruzada).
 *   4. CONSOLIDAÇÃO  — o diretor junta tudo e apresenta a resposta final com recomendação.
 *
 * Tudo é gravado em ai_responses (papel: plan / contribution / review / final), então o histórico
 * mostra exatamente quem fez o quê. Se uma IA falhar, as outras seguem; se o diretor falhar na
 * consolidação, outra IA que tenha participado assume essa etapa.
 */
import { z } from 'zod';
import type { Db } from '../lib/db.js';
import type { ProviderRegistry } from './registry.js';
import { describeProviderError, type AIProvider } from './types.js';
import { audit } from '../lib/audit.js';
import { extractJsonObject } from '../lib/json.js';

export type Phase = 'planning' | 'executing' | 'reviewing' | 'consolidating' | 'done';
export type Role = 'plan' | 'contribution' | 'review' | 'final';

export interface CollaborationInput {
  requestId: string;
  userId: string;
  prompt: string;
  system?: string;
  directorId: string;
  /** Se informado, o diretor só distribui tarefas entre estes. Se vazio, o diretor escolhe. */
  participantIds?: string[];
}

export interface PlanAssignment { provider: string; task: string }
export interface Plan { assignments: PlanAssignment[]; criteria: string; source: 'director' | 'fallback' }

const MAX_TOKENS = { plan: 1500, contribution: 6000, review: 2500, final: 8000 } as const;

const planSchema = z.object({
  participants: z.array(z.object({ provider: z.string(), task: z.string().min(1) })).min(1),
  criteria: z.string().optional(),
});

const BASE_RULES = [
  'Você faz parte da central de inteligência artificial do InstitutoVet (educação e conteúdo em medicina veterinária).',
  'Responda sempre em português do Brasil.',
  'Nunca invente dados, estatísticas, estudos ou referências. Quando não tiver certeza de um fato, diga isso explicitamente.',
].join('\n');

export class Orchestrator {
  private running = new Set<Promise<void>>();

  constructor(
    private db: Db,
    private providers: ProviderRegistry,
    private log: (msg: string) => void = () => {},
  ) {}

  /** Inicia em segundo plano e retorna na hora. */
  start(input: CollaborationInput): void {
    const p = this.run(input)
      .catch((err) => this.log(`[diretor] erro inesperado em ${input.requestId}: ${(err as Error).message}`))
      .finally(() => this.running.delete(p));
    this.running.add(p);
  }

  /** Aguarda todas as colaborações em andamento (usado nos testes e no desligamento). */
  async idle(): Promise<void> {
    while (this.running.size) await Promise.allSettled([...this.running]);
  }

  async run(input: CollaborationInput): Promise<void> {
    const { requestId } = input;
    const director = this.providers.get(input.directorId);
    try {
      if (!director || !director.isConfigured()) throw new Error('A IA diretora não está configurada.');

      // 1. PLANEJAMENTO
      await this.setPhase(requestId, 'planning');
      const candidates = this.candidates(input.participantIds);
      if (candidates.length === 0) throw new Error('Nenhuma IA participante está configurada.');
      const plan = await this.plan(input, director, candidates);
      await this.db.query('UPDATE ai_requests SET plan = $2, participants = $3 WHERE id = $1', [
        requestId, JSON.stringify(plan), plan.assignments.map((a) => a.provider),
      ]);

      // 2. EXECUÇÃO (em paralelo)
      await this.setPhase(requestId, 'executing');
      const contributions = (await Promise.all(plan.assignments.map(async (a) => {
        const provider = this.providers.get(a.provider)!;
        const text = await this.call(requestId, provider, 'contribution', a.task, {
          system: this.system(input.system, `Você é um dos especialistas convocados pelo agente diretor. Faça somente a sua parte, com profundidade.`),
          prompt: [
            '## ETAPA: EXECUÇÃO',
            '### Pedido original do administrador',
            input.prompt,
            '### Sua tarefa específica (definida pelo agente diretor)',
            a.task,
          ].join('\n\n'),
          maxOutputTokens: MAX_TOKENS.contribution,
        });
        return text === null ? null : { provider, task: a.task, text };
      }))).filter((c): c is { provider: AIProvider; task: string; text: string } => c !== null);

      if (contributions.length === 0) throw new Error('Nenhuma IA conseguiu executar sua tarefa. Veja os erros de cada uma abaixo.');

      // 3. REVISÃO CRUZADA (só faz sentido com 2+ contribuições)
      const reviews: { provider: AIProvider; text: string }[] = [];
      if (contributions.length >= 2) {
        await this.setPhase(requestId, 'reviewing');
        const results = await Promise.all(contributions.map(async (self) => {
          const others = contributions.filter((c) => c !== self);
          const text = await this.call(requestId, self.provider, 'review', `Revisar: ${others.map((o) => o.provider.label).join(', ')}`, {
            system: this.system(input.system, 'Você é um revisor exigente e justo. Seu papel é encontrar erros, lacunas e pontos fortes no trabalho dos colegas.'),
            prompt: [
              '## ETAPA: REVISÃO CRUZADA',
              '### Pedido original do administrador',
              input.prompt,
              '### Critérios de avaliação definidos pelo diretor',
              plan.criteria,
              ...others.map((o) => `### Contribuição de ${o.provider.label}\nTarefa: ${o.task}\n\n${o.text}`),
              '### O que fazer',
              [
                'Para CADA contribuição acima, escreva:',
                '- Nota de 0 a 10 e o motivo em uma frase;',
                '- Pontos fortes;',
                '- Erros, imprecisões ou afirmações que precisam de verificação (cite o trecho);',
                '- O que está faltando.',
                'Termine com uma recomendação curta ao diretor sobre o que aproveitar de cada uma.',
              ].join('\n'),
            ].join('\n\n'),
            maxOutputTokens: MAX_TOKENS.review,
          });
          return text === null ? null : { provider: self.provider, text };
        }));
        for (const r of results) if (r) reviews.push(r);
      }

      // 4. CONSOLIDAÇÃO — o diretor; se falhar, outra IA que participou assume.
      await this.setPhase(requestId, 'consolidating');
      const consolidators = [director, ...contributions.map((c) => c.provider).filter((p) => p.id !== director.id)];
      const finalPrompt = [
        '## ETAPA: CONSOLIDAÇÃO',
        '### Pedido original do administrador',
        input.prompt,
        '### Plano que você (diretor) definiu',
        plan.assignments.map((a) => `- ${this.label(a.provider)}: ${a.task}`).join('\n'),
        ...contributions.map((c) => `### Contribuição de ${c.provider.label}\n${c.text}`),
        ...(reviews.length ? reviews.map((r) => `### Revisão feita por ${r.provider.label}\n${r.text}`) : ['### Revisões\nNão houve revisão cruzada (apenas uma contribuição disponível).']),
        '### O que fazer',
        [
          'Produza a resposta final para o administrador, com estas seções:',
          '1. **Resposta consolidada** — o melhor conteúdo combinado, já corrigido com base nas revisões.',
          '2. **Recomendação final** — o que o administrador deve fazer, de forma objetiva.',
          '3. **Divergências e pontos de atenção** — onde as IAs discordaram e o que precisa de verificação humana antes de publicar ou decidir.',
          'Não mencione notas internas nem repita as revisões na íntegra.',
        ].join('\n'),
      ].join('\n\n');

      let finalText: string | null = null;
      for (const p of consolidators) {
        finalText = await this.call(requestId, p, 'final', p.id === director.id ? 'Consolidar como diretor' : 'Consolidar (substituindo o diretor, que falhou)', {
          system: this.system(input.system, 'Você é o AGENTE DIRETOR desta tarefa colaborativa. Sua palavra é a consolidação final.'),
          prompt: finalPrompt,
          maxOutputTokens: MAX_TOKENS.final,
        });
        if (finalText !== null) break;
      }
      if (finalText === null) throw new Error('Nenhuma IA conseguiu consolidar as respostas.');

      await this.db.query(
        `UPDATE ai_requests SET status = 'completed', phase = 'done', final_output = $2, finished_at = now() WHERE id = $1`,
        [requestId, finalText],
      );
      await audit(this.db, {
        userId: input.userId, action: 'ai.collaboration_finished', entity: 'ai_request', entityId: requestId,
        details: { status: 'completed', participants: plan.assignments.map((a) => a.provider), contributions: contributions.length, reviews: reviews.length },
      });
    } catch (err) {
      const message = (err as Error).message;
      await this.db.query(
        `UPDATE ai_requests SET status = 'failed', error = $2, finished_at = now() WHERE id = $1`,
        [requestId, message],
      );
      await audit(this.db, {
        userId: input.userId, action: 'ai.collaboration_finished', entity: 'ai_request', entityId: requestId,
        details: { status: 'failed', error: message },
      });
    }
  }

  // ---- etapas auxiliares ----

  private candidates(ids?: string[]): AIProvider[] {
    const list = ids?.length ? ids.map((id) => this.providers.get(id)).filter((p): p is AIProvider => !!p) : [...this.providers.values()];
    return list.filter((p) => p.isConfigured());
  }

  private async plan(input: CollaborationInput, director: AIProvider, candidates: AIProvider[]): Promise<Plan> {
    const manual = !!input.participantIds?.length;
    const text = await this.call(input.requestId, director, 'plan', 'Planejar e distribuir tarefas', {
      system: this.system(input.system, 'Você é o AGENTE DIRETOR. Você coordena outras IAs: decide quem participa e o que cada uma faz.'),
      prompt: [
        '## ETAPA: PLANEJAMENTO',
        '### Pedido do administrador',
        input.prompt,
        '### IAs disponíveis',
        candidates.map((p) => `- id "${p.id}": ${p.label}`).join('\n'),
        '### O que fazer',
        manual
          ? 'O administrador definiu que TODAS as IAs acima participam. Escreva uma tarefa específica e diferente para cada uma, de modo que os trabalhos se complementem.'
          : 'Escolha quais IAs devem participar (use só as necessárias; pode ser uma, duas ou todas) e escreva uma tarefa específica para cada uma, de modo que os trabalhos se complementem.',
        'Defina também os critérios que serão usados na revisão cruzada.',
        'Responda APENAS com JSON válido, sem texto antes ou depois, neste formato:',
        '{"participants":[{"provider":"<id>","task":"<tarefa detalhada>"}],"criteria":"<critérios de avaliação>"}',
      ].join('\n\n'),
      maxOutputTokens: MAX_TOKENS.plan,
    });

    const allowed = new Set(candidates.map((p) => p.id));
    const parsed = text ? parsePlan(text) : null;
    if (parsed) {
      const seen = new Set<string>();
      let assignments = parsed.participants.filter((a) => allowed.has(a.provider) && !seen.has(a.provider) && seen.add(a.provider));
      if (manual) {
        // Garante que todas as escolhidas pelo administrador participem, mesmo se o diretor esquecer alguma.
        for (const c of candidates) if (!seen.has(c.id)) assignments.push({ provider: c.id, task: input.prompt });
      }
      if (assignments.length > 0) {
        return {
          assignments,
          criteria: parsed.criteria?.trim() || 'Precisão técnica, clareza, utilidade prática e ausência de afirmações sem fundamento.',
          source: 'director',
        };
      }
    }
    // Plano reserva: o diretor falhou ou devolveu algo inválido — todas as candidatas fazem o pedido completo.
    return {
      assignments: candidates.map((p) => ({ provider: p.id, task: input.prompt })),
      criteria: 'Precisão técnica, clareza, utilidade prática e ausência de afirmações sem fundamento.',
      source: 'fallback',
    };
  }

  /** Chama uma IA e grava o resultado (ou o erro). Retorna o texto, ou null se falhou. */
  private async call(
    requestId: string, provider: AIProvider, role: Role, task: string,
    input: { system: string; prompt: string; maxOutputTokens: number },
  ): Promise<string | null> {
    const started = Date.now();
    try {
      const res = await provider.generate(input);
      await this.db.query(
        `INSERT INTO ai_responses (request_id, provider, model, role, task, output, input_tokens, output_tokens, latency_ms)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
        [requestId, provider.id, res.model, role, task, res.text, res.inputTokens, res.outputTokens, Date.now() - started],
      );
      return res.text.trim() ? res.text : null;
    } catch (err) {
      await this.db.query(
        `INSERT INTO ai_responses (request_id, provider, model, role, task, error, latency_ms) VALUES ($1, $2, $3, $4, $5, $6, $7)`,
        [requestId, provider.id, provider.defaultModel, role, task, describeProviderError(provider.label, err), Date.now() - started],
      );
      return null;
    }
  }

  private async setPhase(requestId: string, phase: Phase) {
    await this.db.query('UPDATE ai_requests SET phase = $2 WHERE id = $1', [requestId, phase]);
  }

  private system(userSystem: string | undefined, roleText: string): string {
    return [BASE_RULES, roleText, userSystem ? `Instruções do administrador:\n${userSystem}` : ''].filter(Boolean).join('\n\n');
  }

  private label(id: string): string {
    return this.providers.get(id)?.label ?? id;
  }
}

/** Extrai e valida o JSON do plano (aceita ```json ... ``` e texto em volta). */
export function parsePlan(text: string): z.infer<typeof planSchema> | null {
  const parsed = planSchema.safeParse(extractJsonObject(text));
  return parsed.success ? parsed.data : null;
}
