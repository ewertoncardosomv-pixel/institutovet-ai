/**
 * Contrato comum a todas as IAs. Para adicionar uma nova IA no futuro:
 * 1) criar um arquivo em ai/providers/ que implemente AIProvider;
 * 2) registrá-lo em ai/registry.ts.
 * O resto do sistema (rotas, histórico, painel, agente diretor) não precisa mudar.
 */
export interface GenerateInput {
  prompt: string;
  system?: string;
  model?: string;
  maxOutputTokens?: number;
}

export interface GenerateResult {
  text: string;
  model: string;
  inputTokens: number | null;
  outputTokens: number | null;
}

/** Uma página da internet consultada pela busca oficial da IA (vem dos metadados da API, nunca do texto da IA). */
export interface WebSource {
  url: string;
  title: string;
}

export interface ResearchInput extends GenerateInput {
  /** Máximo de buscas que a IA pode fazer nesta chamada (quando a API permite limitar). */
  maxSearches?: number;
}

export interface ResearchResult extends GenerateResult {
  /**
   * Texto com marcações [n] apontando para sources[n-1]. As marcações são inseridas pelo
   * conector a partir das citações devolvidas pela API — não são escritas pela IA.
   */
  text: string;
  sources: WebSource[];
  /** Buscas feitas pela IA (quando a API informa). */
  queries: string[];
}

export interface AIProvider {
  readonly id: string;
  readonly label: string;
  readonly vendor: string;
  readonly defaultModel: string;
  isConfigured(): boolean;
  generate(input: GenerateInput): Promise<GenerateResult>;
  /** Opcional: resposta com busca na internet pela ferramenta oficial da IA. */
  research?(input: ResearchInput): Promise<ResearchResult>;
  listModels(): Promise<string[]>;
}

/**
 * Junta as fontes citadas num texto com marcações [n]. Cada citação é {start, end, source} em
 * posições de caractere do texto. Fontes repetidas (mesma URL) recebem o mesmo número.
 */
export function applyCitations(
  text: string,
  citations: { end: number; source: WebSource }[],
  extraSources: WebSource[] = [],
): { text: string; sources: WebSource[] } {
  const sources: WebSource[] = [];
  const indexOf = new Map<string, number>();
  const number = (s: WebSource): number => {
    const key = normalizeUrl(s.url);
    let n = indexOf.get(key);
    if (n === undefined) {
      sources.push({ url: cleanUrl(s.url), title: s.title || hostOf(s.url) });
      n = sources.length;
      indexOf.set(key, n);
    }
    return n;
  };
  // Numera na ordem em que aparecem no texto.
  const sorted = [...citations].filter((c) => c.source.url).sort((a, b) => a.end - b.end);
  const marks = new Map<number, Set<number>>();
  for (const c of sorted) {
    const n = number(c.source);
    let end = Math.max(0, Math.min(text.length, c.end));
    while (end > 0 && /\s/.test(text[end - 1]!)) end--; // a marcação fica colada à frase, antes do espaço
    if (!marks.has(end)) marks.set(end, new Set());
    marks.get(end)!.add(n);
  }
  let out = text;
  for (const end of [...marks.keys()].sort((a, b) => b - a)) {
    const label = [...marks.get(end)!].sort((a, b) => a - b).map((n) => `[${n}]`).join('');
    out = `${out.slice(0, end)} ${label}${out.slice(end)}`;
  }
  for (const s of extraSources) if (s.url) number(s);
  return { text: out, sources };
}

/** Pesquisa com busca na internet demora mais: usa o dobro do tempo normal, no mínimo 4 minutos. */
export function researchTimeout(timeoutMs: number): number {
  return Math.max(timeoutMs * 2, 240_000);
}

export function hostOf(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./, '');
  } catch {
    return url.slice(0, 80);
  }
}

/** Remove marcações de rastreamento (utm_*) que alguns buscadores acrescentam (ex.: utm_source=openai). */
export function cleanUrl(url: string): string {
  try {
    const u = new URL(url);
    let changed = false;
    for (const k of [...u.searchParams.keys()]) if (/^utm_/i.test(k)) { u.searchParams.delete(k); changed = true; }
    return changed ? u.toString() : url;
  } catch {
    return url;
  }
}

export function normalizeUrl(url: string): string {
  try {
    const u = new URL(url);
    u.hash = '';
    for (const k of [...u.searchParams.keys()]) if (/^utm_/i.test(k)) u.searchParams.delete(k);
    return u.toString().replace(/\/$/, '');
  } catch {
    return url;
  }
}

export class ProviderNotConfiguredError extends Error {
  constructor(label: string) {
    super(`${label}: chave de API não configurada no .env do backend.`);
    this.name = 'ProviderNotConfiguredError';
  }
}

/** Extrai o motivo de um 429 (ex.: qual cota do Google acabou), sem chaves e em tamanho legível. */
function quotaDetail(message: string): string {
  const clean = message.replace(/(sk|AIza|sk-ant|AQ\.)[-_.A-Za-z0-9]{10,}/g, '[chave ocultada]');
  // O Google manda JSON; pega a mensagem principal e as métricas de cota violadas.
  const msg = /"message"\s*:\s*"([^"]{5,400})/.exec(clean)?.[1] ?? clean;
  const metrics = [...new Set([...clean.matchAll(/"quotaMetric"\s*:\s*"([^"]+)"/g)].map((m) => m[1]!.split('/').pop()))];
  const text = msg.replace(/\\n/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 300);
  return [text, metrics.length ? `(cotas: ${metrics.join(', ')})` : ''].filter(Boolean).join(' ');
}

/** Traduz erros dos SDKs para mensagens claras, sem vazar a chave. */
export function describeProviderError(label: string, err: unknown): string {
  const e = err as { status?: number; code?: string; name?: string; message?: string };
  const status = typeof e?.status === 'number' ? e.status : undefined;
  if (err instanceof ProviderNotConfiguredError) return err.message;
  if (status === 401 || status === 403) return `${label}: chave de API inválida ou sem permissão (HTTP ${status}).`;
  if (status === 404) return `${label}: modelo não encontrado (HTTP 404). Confira o nome do modelo no .env.`;
  if (status === 429) {
    const detail = quotaDetail(e?.message ?? '');
    return `${label}: limite de uso ou cota esgotada (HTTP 429).${detail ? ` Detalhe do fornecedor: ${detail}` : ''}`;
  }
  if (status !== undefined && status >= 500) return `${label}: o serviço da IA respondeu com erro (HTTP ${status}). Tente de novo.`;
  if (e?.name?.includes('Timeout') || /timed? ?out/i.test(e?.message ?? '')) return `${label}: tempo de resposta esgotado.`;
  if (e?.name === 'APIConnectionError' || /ENOTFOUND|ECONNREFUSED|ECONNRESET|fetch failed|connection error/i.test(e?.message ?? '')) {
    return `${label}: sem conexão com o serviço (verifique a internet/firewall).`;
  }
  const msg = (e?.message ?? String(err)).replace(/(sk|AIza|sk-ant)[-_A-Za-z0-9]{10,}/g, '[chave ocultada]');
  return `${label}: ${status ? `HTTP ${status} — ` : ''}${msg.slice(0, 400)}`;
}
