/** Cliente HTTP do painel. A sessão vai no cookie httpOnly — o JavaScript não tem acesso a ela. */
export class ApiError extends Error {
  constructor(message: string, readonly status: number, readonly fields?: { field: string; message: string }[]) {
    super(message);
  }
}

export async function api<T = unknown>(path: string, options: { method?: string; body?: unknown } = {}): Promise<T> {
  const res = await fetch(`/api${path}`, {
    method: options.method ?? 'GET',
    credentials: 'same-origin',
    headers: options.body !== undefined ? { 'Content-Type': 'application/json' } : undefined,
    body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
  });
  const text = await res.text();
  const data = text ? JSON.parse(text) : null;
  if (!res.ok) {
    const msg = data?.fields?.length
      ? `${data.error} ${data.fields.map((f: { message: string }) => f.message).join('; ')}`
      : data?.error ?? `Erro ${res.status}`;
    if (res.status === 401 && path !== '/auth/login' && path !== '/auth/me') window.dispatchEvent(new Event('ivai:unauthorized'));
    throw new ApiError(msg, res.status, data?.fields);
  }
  return data as T;
}

export type Permission = 'ai.use' | 'ai.manage' | 'history.view' | 'users.manage' | 'audit.view' | 'backup.manage' | 'content.edit' | 'content.approve' | 'catalog.edit' | 'marketing.edit' | 'marketing.publish' | 'reports.view' | 'integrations.manage' | 'site.manage' | 'site.approve' | 'sales.view' | 'sales.import' | 'leads.view' | 'leads.edit' | 'leads.privacy' | 'whatsapp.view' | 'whatsapp.send' | 'studio.produce' | 'studio.approve' | 'studio.teachers';

export interface CurrentUser {
  id: string;
  name: string;
  email: string;
  isSuperadmin: boolean;
  permissions: Permission[];
}

export interface ProviderInfo {
  id: string;
  label: string;
  vendor: string;
  defaultModel: string;
  configured: boolean;
  /** A IA tem busca oficial na internet (usada no módulo de Tendências). */
  webSearch?: boolean;
  lastTest: { model: string; ok: boolean; error: string | null; latency_ms: number | null; created_at: string } | null;
}

export interface AIResponse {
  id: string;
  provider: string;
  model: string;
  role: 'answer' | 'plan' | 'contribution' | 'review' | 'final';
  task: string | null;
  output: string | null;
  error: string | null;
  /** Páginas da internet usadas (pesquisa de tendências); vêm dos metadados oficiais da busca. */
  sources?: WebSource[] | null;
  queries?: string[] | null;
  input_tokens: number | null;
  output_tokens: number | null;
  latency_ms: number | null;
  created_at: string;
}

export interface AIRequestDetail {
  request: {
    id: string; user_id: string; user_name: string | null; mode: 'single' | 'collaborative' | 'pipeline' | 'research'; title: string | null;
    system_prompt: string | null; prompt: string; status: 'running' | 'completed' | 'failed';
    created_at: string; finished_at: string | null;
    // Modo colaborativo
    director: string | null;
    participants: string[] | null;
    // fase do colaborativo, ou a chave da etapa atual numa linha de produção
    phase: string | null;
    plan: CollaborationPlan | PipelinePlan | ResearchPlan | null;
    // Linha de produção (Artigos)
    template?: string | null;
    inputs?: Record<string, string> | null;
    content_id?: string | null;
    // Pesquisa de tendências
    report?: TrendReport | null;
    final_output: string | null;
    error: string | null;
  };
  responses: AIResponse[];
}

export interface WebSource { url: string; title: string }
export type Evidence = 'forte' | 'moderada' | 'fraca' | 'sinal_de_mercado';
export interface Trend {
  titulo: string; descricao: string; por_que_agora: string; evidencia: Evidence; relevancia_brasil: string;
  fontes: { id: string; url: string; title: string }[];
  encontrada_por: string[];
  ideias: { artigo: string; curso: string; post: string };
}
export interface TrendReport {
  resumo: string; tendencias: Trend[]; lacunas: string[]; avisos: string[];
  fontes: (WebSource & { id: string; providers: string[] })[];
}
export interface ResearchPlan { researchers: string[]; consolidator: string }

export interface CollaborationPlan { assignments: { provider: string; task: string }[]; criteria: string; source: 'director' | 'fallback' }
export interface PipelinePlan { steps: { key: string; label: string; provider: string }[] }
