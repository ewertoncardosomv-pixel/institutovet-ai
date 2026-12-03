import type { Db } from '../lib/db.js';
import { describeProviderError, type AIProvider } from './types.js';

export interface SingleRequestInput {
  userId: string;
  prompt: string;
  system?: string;
  model?: string;
  title?: string;
  maxOutputTokens?: number;
}

export interface SingleRequestResult {
  requestId: string;
  status: 'completed' | 'failed';
  text: string | null;
  error: string | null;
}

/**
 * Faz uma solicitação a UMA IA e grava tudo no histórico (ai_requests + ai_responses).
 * Usado pelo Console e por qualquer módulo que precise da IA (ex.: sugestão de SEO),
 * para que todo uso de IA no sistema fique registrado do mesmo jeito.
 */
export async function runSingleRequest(db: Db, provider: AIProvider, input: SingleRequestInput): Promise<SingleRequestResult> {
  const { rows } = await db.query<{ id: string }>(
    `INSERT INTO ai_requests (user_id, mode, title, system_prompt, prompt, status)
     VALUES ($1, 'single', $2, $3, $4, 'running') RETURNING id`,
    [input.userId, input.title ?? null, input.system ?? null, input.prompt],
  );
  const requestId = rows[0]!.id;
  const started = Date.now();
  let result: SingleRequestResult;
  try {
    const res = await provider.generate({ prompt: input.prompt, system: input.system, model: input.model, maxOutputTokens: input.maxOutputTokens });
    await db.query(
      `INSERT INTO ai_responses (request_id, provider, model, output, input_tokens, output_tokens, latency_ms)
       VALUES ($1, $2, $3, $4, $5, $6, $7)`,
      [requestId, provider.id, res.model, res.text, res.inputTokens, res.outputTokens, Date.now() - started],
    );
    result = { requestId, status: 'completed', text: res.text, error: null };
  } catch (err) {
    const error = describeProviderError(provider.label, err);
    await db.query(
      `INSERT INTO ai_responses (request_id, provider, model, error, latency_ms) VALUES ($1, $2, $3, $4, $5)`,
      [requestId, provider.id, input.model || provider.defaultModel, error, Date.now() - started],
    );
    result = { requestId, status: 'failed', text: null, error };
  }
  await db.query('UPDATE ai_requests SET status = $2, finished_at = now() WHERE id = $1', [requestId, result.status]);
  return result;
}
