/**
 * Chamadas HTTP às integrações externas, com tempo-limite e mensagens de erro em português.
 * Nunca inclui credenciais nas mensagens.
 */
export class IntegrationError extends Error {
  constructor(message: string, readonly status?: number) {
    super(message);
    this.name = 'IntegrationError';
  }
}

export type FetchLike = typeof fetch;

export async function requestJson(
  fetchFn: FetchLike, service: string, url: string, init: RequestInit = {}, timeoutMs = 20_000,
): Promise<unknown> {
  let res: Response;
  try {
    res = await fetchFn(url, { ...init, signal: AbortSignal.timeout(timeoutMs) });
  } catch (err) {
    const name = (err as Error).name;
    if (name === 'TimeoutError' || name === 'AbortError') throw new IntegrationError(`${service}: não respondeu em ${timeoutMs / 1000} s.`);
    throw new IntegrationError(`${service}: não foi possível conectar (${(err as Error).message}). Confira a internet do computador.`);
  }
  const text = await res.text();
  let body: unknown = null;
  try { body = text ? JSON.parse(text) : null; } catch { /* resposta não-JSON */ }
  if (!res.ok) {
    const detail = providerMessage(body) || text.slice(0, 200);
    if (res.status === 401 || res.status === 403) {
      throw new IntegrationError(`${service}: credenciais recusadas (HTTP ${res.status}). Confira se foram copiadas inteiras e se têm a permissão necessária.${detail ? ` Detalhe: ${detail}` : ''}`, res.status);
    }
    if (res.status === 429) throw new IntegrationError(`${service}: limite de requisições atingido (HTTP 429). Tente de novo em alguns minutos.`, res.status);
    throw new IntegrationError(`${service}: erro HTTP ${res.status}.${detail ? ` Detalhe: ${detail}` : ''}`, res.status);
  }
  return body;
}

function providerMessage(body: unknown): string {
  if (!body || typeof body !== 'object') return '';
  const b = body as Record<string, unknown>;
  if (Array.isArray(b.errors) && b.errors.length) {
    return b.errors.map((e) => (e && typeof e === 'object' ? String((e as Record<string, unknown>).message ?? '') : String(e))).filter(Boolean).join('; ').slice(0, 300);
  }
  for (const k of ['error_description', 'message', 'error']) if (typeof b[k] === 'string') return (b[k] as string).slice(0, 300);
  return '';
}

/**
 * Descreve a ESTRUTURA de um JSON (nomes dos campos e tipos), sem os valores.
 * Usado para conferir o formato real da resposta sem expor dados pessoais de compradores.
 */
export function describeShape(value: unknown, depth = 0): unknown {
  if (depth > 6) return '…';
  if (Array.isArray(value)) return value.length ? [describeShape(value[0], depth + 1)] : [];
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value as Record<string, unknown>).map(([k, v]) => [k, describeShape(v, depth + 1)]));
  }
  return value === null ? 'null' : typeof value;
}
