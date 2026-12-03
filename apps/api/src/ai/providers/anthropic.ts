import Anthropic from '@anthropic-ai/sdk';
import {
  ProviderNotConfiguredError, applyCitations,
  type AIProvider, type GenerateInput, type GenerateResult, type ResearchInput, type ResearchResult, type WebSource,
  researchTimeout,
} from '../types.js';

/** Quantas vezes continuar quando a API pausa uma busca longa (stop_reason "pause_turn"). */
const MAX_CONTINUATIONS = 4;

const DEFAULT_MAX_TOKENS = 4096;

export class AnthropicProvider implements AIProvider {
  readonly id = 'anthropic';
  readonly label = 'Claude (Anthropic)';
  readonly vendor = 'Anthropic';
  private client: Anthropic | null;

  constructor(apiKey: string, readonly defaultModel: string, private timeoutMs: number) {
    this.client = apiKey ? new Anthropic({ apiKey, timeout: timeoutMs, maxRetries: 1 }) : null;
  }

  isConfigured(): boolean {
    return this.client !== null;
  }

  private requireClient(): Anthropic {
    if (!this.client) throw new ProviderNotConfiguredError(this.label);
    return this.client;
  }

  async generate(input: GenerateInput): Promise<GenerateResult> {
    const client = this.requireClient();
    const model = input.model || this.defaultModel;
    const res = await client.messages.create({
      model,
      max_tokens: input.maxOutputTokens ?? DEFAULT_MAX_TOKENS,
      ...(input.system ? { system: input.system } : {}),
      messages: [{ role: 'user', content: input.prompt }],
    });
    const text = res.content
      .map((block) => (block.type === 'text' ? block.text : ''))
      .join('');
    return {
      text,
      model: res.model ?? model,
      inputTokens: res.usage?.input_tokens ?? null,
      outputTokens: res.usage?.output_tokens ?? null,
    };
  }

  /** Busca na internet pela ferramenta oficial "web_search" (versão básica, sem execução de código). */
  async research(input: ResearchInput): Promise<ResearchResult> {
    const client = this.requireClient();
    const model = input.model || this.defaultModel;
    const messages: Anthropic.MessageParam[] = [{ role: 'user', content: input.prompt }];
    const assistant: Anthropic.ContentBlock[] = [];
    let usedModel = model;
    let inputTokens = 0;
    let outputTokens = 0;
    for (let i = 0; i <= MAX_CONTINUATIONS; i++) {
      const res = await client.messages.create({
        model,
        max_tokens: input.maxOutputTokens ?? DEFAULT_MAX_TOKENS,
        ...(input.system ? { system: input.system } : {}),
        tools: [{
          type: 'web_search_20250305', name: 'web_search', max_uses: input.maxSearches ?? 8,
          user_location: { type: 'approximate', country: 'BR' },
        }],
        messages: assistant.length ? [...messages, { role: 'assistant', content: assistant as Anthropic.ContentBlockParam[] }] : messages,
      }, { timeout: researchTimeout(this.timeoutMs) });
      usedModel = res.model ?? model;
      inputTokens += res.usage?.input_tokens ?? 0;
      outputTokens += res.usage?.output_tokens ?? 0;
      assistant.push(...res.content);
      if (res.stop_reason !== 'pause_turn') break;
    }
    const queries: string[] = [];
    const citations: { end: number; source: WebSource }[] = [];
    let text = '';
    for (const block of assistant) {
      if (block.type === 'server_tool_use' && block.name === 'web_search') {
        const q = (block.input as { query?: unknown })?.query;
        if (typeof q === 'string') queries.push(q);
      }
      if (block.type === 'text') {
        text += block.text;
        for (const c of block.citations ?? []) {
          if (c.type === 'web_search_result_location') citations.push({ end: text.length, source: { url: c.url, title: c.title ?? '' } });
        }
      }
    }
    const cited = applyCitations(text, citations);
    return { text: cited.text, sources: cited.sources, queries, model: usedModel, inputTokens, outputTokens };
  }

  async listModels(): Promise<string[]> {
    const client = this.requireClient();
    const ids: string[] = [];
    for await (const m of client.models.list()) ids.push(m.id);
    return ids.sort();
  }
}
