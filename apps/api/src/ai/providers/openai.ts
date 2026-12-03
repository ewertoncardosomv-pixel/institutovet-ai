import OpenAI from 'openai';
import {
  ProviderNotConfiguredError, applyCitations,
  type AIProvider, type GenerateInput, type GenerateResult, type ResearchInput, type ResearchResult, type WebSource,
  researchTimeout,
} from '../types.js';

export class OpenAIProvider implements AIProvider {
  readonly id = 'openai';
  readonly label = 'ChatGPT (OpenAI)';
  readonly vendor = 'OpenAI';
  private client: OpenAI | null;

  constructor(apiKey: string, readonly defaultModel: string, private timeoutMs: number) {
    this.client = apiKey ? new OpenAI({ apiKey, timeout: timeoutMs, maxRetries: 1 }) : null;
  }

  isConfigured(): boolean {
    return this.client !== null;
  }

  private requireClient(): OpenAI {
    if (!this.client) throw new ProviderNotConfiguredError(this.label);
    return this.client;
  }

  async generate(input: GenerateInput): Promise<GenerateResult> {
    const client = this.requireClient();
    const model = input.model || this.defaultModel;
    // API oficial "Responses" (a recomendada pela OpenAI para modelos atuais).
    const res = await client.responses.create({
      model,
      input: input.prompt,
      ...(input.system ? { instructions: input.system } : {}),
      ...(input.maxOutputTokens ? { max_output_tokens: input.maxOutputTokens } : {}),
    });
    return {
      text: res.output_text ?? '',
      model: res.model ?? model,
      inputTokens: res.usage?.input_tokens ?? null,
      outputTokens: res.usage?.output_tokens ?? null,
    };
  }

  /** Busca na internet pela ferramenta oficial "web_search" da Responses API. */
  async research(input: ResearchInput): Promise<ResearchResult> {
    const client = this.requireClient();
    const model = input.model || this.defaultModel;
    const res = await client.responses.create({
      model,
      input: input.prompt,
      tools: [{ type: 'web_search', search_context_size: 'medium', user_location: { type: 'approximate', country: 'BR' } }],
      // Limite de buscas (cada busca é cobrada à parte).
      ...(input.maxSearches ? { max_tool_calls: input.maxSearches } : {}),
      ...(input.system ? { instructions: input.system } : {}),
      ...(input.maxOutputTokens ? { max_output_tokens: input.maxOutputTokens } : {}),
    }, { timeout: researchTimeout(this.timeoutMs) });
    const queries: string[] = [];
    let text = '';
    const citations: { end: number; source: WebSource }[] = [];
    for (const item of res.output) {
      if (item.type === 'web_search_call' && item.action.type === 'search') {
        if (item.action.query) queries.push(item.action.query);
        for (const q of item.action.queries ?? []) if (!queries.includes(q)) queries.push(q);
      }
      if (item.type === 'message') {
        for (const part of item.content) {
          if (part.type !== 'output_text') continue;
          const offset = text.length;
          for (const a of part.annotations) {
            if (a.type === 'url_citation') citations.push({ end: offset + a.end_index, source: { url: a.url, title: a.title } });
          }
          text += part.text;
        }
      }
    }
    const cited = applyCitations(text, citations);
    return {
      text: cited.text,
      sources: cited.sources,
      queries,
      model: res.model ?? model,
      inputTokens: res.usage?.input_tokens ?? null,
      outputTokens: res.usage?.output_tokens ?? null,
    };
  }

  async listModels(): Promise<string[]> {
    const client = this.requireClient();
    const ids: string[] = [];
    for await (const m of client.models.list()) ids.push(m.id);
    return ids.sort();
  }
}
