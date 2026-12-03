import { GoogleGenAI } from '@google/genai';
import {
  ProviderNotConfiguredError, applyCitations, cleanUrl, hostOf,
  type AIProvider, type GenerateInput, type GenerateResult, type ResearchInput, type ResearchResult, type WebSource,
  researchTimeout,
} from '../types.js';

/**
 * O Google devolve as fontes como links de redirecionamento temporários
 * (vertexaisearch.cloud.google.com/grounding-api-redirect/...). Resolve para o endereço real da página;
 * se não conseguir, mantém o link do Google (que ainda funciona por um tempo).
 */
export async function resolveGoogleRedirect(url: string, timeoutMs = 6000): Promise<string> {
  if (!/grounding-api-redirect/.test(url)) return url;
  try {
    const res = await fetch(url, { method: 'HEAD', redirect: 'manual', signal: AbortSignal.timeout(timeoutMs) });
    const loc = res.headers.get('location');
    return loc && /^https?:\/\//.test(loc) ? loc : url;
  } catch {
    return url;
  }
}


/** O Google responde 503/429 de vez em quando (serviço ocupado). Tenta de novo antes de desistir. */
const RETRY_DELAYS_MS = [3000, 8000];
function isTransient(e: unknown): boolean {
  const x = e as { status?: number; code?: number; message?: string };
  const code = x.status ?? x.code;
  return code === 429 || code === 500 || code === 503 || /\b(503|429)\b|UNAVAILABLE|overloaded|high demand/i.test(x.message ?? '');
}
async function withRetry<T>(fn: () => Promise<T>): Promise<T> {
  for (let attempt = 0; ; attempt++) {
    try {
      return await fn();
    } catch (err) {
      if (attempt >= RETRY_DELAYS_MS.length || !isTransient(err)) throw err;
      await new Promise((r) => setTimeout(r, RETRY_DELAYS_MS[attempt]));
    }
  }
}

export class GeminiProvider implements AIProvider {
  readonly id = 'gemini';
  readonly label = 'Gemini (Google)';
  readonly vendor = 'Google';
  private client: GoogleGenAI | null;

  constructor(apiKey: string, readonly defaultModel: string, private timeoutMs: number) {
    this.client = apiKey ? new GoogleGenAI({ apiKey, httpOptions: { timeout: timeoutMs } }) : null;
  }

  isConfigured(): boolean {
    return this.client !== null;
  }

  private requireClient(): GoogleGenAI {
    if (!this.client) throw new ProviderNotConfiguredError(this.label);
    return this.client;
  }

  async generate(input: GenerateInput): Promise<GenerateResult> {
    const client = this.requireClient();
    const model = input.model || this.defaultModel;
    const res = await withRetry(() => client.models.generateContent({
      model,
      contents: input.prompt,
      config: {
        ...(input.system ? { systemInstruction: input.system } : {}),
        ...(input.maxOutputTokens ? { maxOutputTokens: input.maxOutputTokens } : {}),
      },
    }));
    return {
      text: res.text ?? '',
      model: res.modelVersion ?? model,
      inputTokens: res.usageMetadata?.promptTokenCount ?? null,
      outputTokens: res.usageMetadata?.candidatesTokenCount ?? null,
    };
  }

  /** Busca na internet pela ferramenta oficial "Google Search" (grounding). */
  async research(input: ResearchInput): Promise<ResearchResult> {
    const client = this.requireClient();
    const model = input.model || this.defaultModel;
    const res = await withRetry(() => client.models.generateContent({
      model,
      contents: input.prompt,
      config: {
        tools: [{ googleSearch: {} }],
        httpOptions: { timeout: researchTimeout(this.timeoutMs) },
        ...(input.system ? { systemInstruction: input.system } : {}),
        ...(input.maxOutputTokens ? { maxOutputTokens: input.maxOutputTokens } : {}),
      },
    }));
    const candidate = res.candidates?.[0];
    const parts = candidate?.content?.parts ?? [];
    // Texto montado parte a parte (sem "pensamentos"), guardando onde cada parte começa.
    const partStart = new Map<number, number>();
    let text = '';
    parts.forEach((p, i) => {
      if (typeof p.text === 'string' && !p.thought) {
        partStart.set(i, text.length);
        text += p.text;
      }
    });
    const meta = candidate?.groundingMetadata;
    const chunks = meta?.groundingChunks ?? [];
    const chunkSource = (i: number): WebSource | null => {
      const web = chunks[i]?.web;
      return web?.uri ? { url: web.uri, title: web.title ?? '' } : null;
    };
    const citations: { end: number; source: WebSource }[] = [];
    for (const sup of meta?.groundingSupports ?? []) {
      const seg = sup.segment;
      const start = partStart.get(seg?.partIndex ?? 0);
      if (!seg || start === undefined || seg.endIndex === undefined) continue;
      // As posições do Google são em bytes (UTF-8) dentro da parte; converte para caracteres.
      const partText = parts[seg.partIndex ?? 0]!.text!;
      const endChar = start + Buffer.from(partText, 'utf8').subarray(0, seg.endIndex).toString('utf8').length;
      for (const idx of sup.groundingChunkIndices ?? []) {
        const src = chunkSource(idx);
        if (src) citations.push({ end: endChar, source: src });
      }
    }
    // Sem posições de citação: as páginas usadas na resposta entram como fontes da resposta inteira.
    const extra = citations.length ? [] : chunks.map((_, i) => chunkSource(i)).filter((s): s is WebSource => !!s);
    const cited = applyCitations(text, citations, extra);
    const sources = await Promise.all(cited.sources.map(async (s) => {
      const url = cleanUrl(await resolveGoogleRedirect(s.url));
      // O Google costuma pôr o domínio no título; com o endereço real, mostra o domínio verdadeiro.
      return { url, title: s.title && s.title !== hostOf(s.url) ? s.title : hostOf(url) };
    }));
    return {
      text: cited.text,
      sources,
      queries: meta?.webSearchQueries ?? [],
      model: res.modelVersion ?? model,
      inputTokens: res.usageMetadata?.promptTokenCount ?? null,
      outputTokens: res.usageMetadata?.candidatesTokenCount ?? null,
    };
  }

  async listModels(): Promise<string[]> {
    const client = this.requireClient();
    const ids: string[] = [];
    const pager = await client.models.list();
    for await (const m of pager) {
      // Só modelos que geram texto; o nome vem como "models/gemini-...".
      if (m.name && (!m.supportedActions || m.supportedActions.includes('generateContent'))) {
        ids.push(m.name.replace(/^models\//, ''));
      }
    }
    return ids.sort();
  }
}
