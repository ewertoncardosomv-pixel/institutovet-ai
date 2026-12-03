import type { AppConfig } from '../config.js';
import type { AIProvider } from './types.js';
import { OpenAIProvider } from './providers/openai.js';
import { GeminiProvider } from './providers/gemini.js';
import { AnthropicProvider } from './providers/anthropic.js';

export type ProviderRegistry = Map<string, AIProvider>;

/** Ponto único onde as IAs são registradas. Nova IA = nova linha aqui. */
export function createProviderRegistry(config: AppConfig): ProviderRegistry {
  const timeoutMs = config.AI_TIMEOUT_SECONDS * 1000;
  const providers: AIProvider[] = [
    new OpenAIProvider(config.OPENAI_API_KEY, config.OPENAI_MODEL, timeoutMs),
    new GeminiProvider(config.GEMINI_API_KEY, config.GEMINI_MODEL, timeoutMs),
    new AnthropicProvider(config.ANTHROPIC_API_KEY, config.ANTHROPIC_MODEL, timeoutMs),
  ];
  return new Map(providers.map((p) => [p.id, p]));
}
