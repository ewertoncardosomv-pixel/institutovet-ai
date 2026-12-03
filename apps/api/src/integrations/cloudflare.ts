/**
 * Conector da API oficial do Cloudflare (somente leitura do Cloudflare Pages).
 * GET /client/v4/accounts/{account_id}/pages/projects — lista os projetos e de onde vêm os arquivos
 * (repositório GitHub/GitLab ou envio direto).
 */
import { IntegrationError, requestJson, type FetchLike } from './http.js';

export const CLOUDFLARE_API = 'https://api.cloudflare.com/client/v4';

export interface PagesProject {
  name: string;
  subdomain: string | null;
  domains: string[];
  productionBranch: string | null;
  createdOn: string | null;
  /** null = projeto sem repositório ligado (arquivos enviados direto: painel ou Wrangler). */
  source: { type: string; owner: string | null; repo: string | null; branch: string | null } | null;
  latestDeployment: { url: string | null; createdOn: string | null; trigger: string | null; branch: string | null; commitMessage: string | null } | null;
}

const str = (v: unknown) => (typeof v === 'string' && v ? v : null);

export function mapProject(p: Record<string, unknown>): PagesProject {
  const src = p.source as Record<string, unknown> | undefined;
  const cfg = (src?.config ?? {}) as Record<string, unknown>;
  const dep = p.latest_deployment as Record<string, unknown> | undefined;
  const trig = (dep?.deployment_trigger ?? {}) as Record<string, unknown>;
  const meta = (trig.metadata ?? {}) as Record<string, unknown>;
  return {
    name: String(p.name ?? ''),
    subdomain: str(p.subdomain),
    domains: Array.isArray(p.domains) ? p.domains.map(String) : [],
    productionBranch: str(p.production_branch),
    createdOn: str(p.created_on),
    source: src && str(src.type) ? { type: String(src.type), owner: str(cfg.owner), repo: str(cfg.repo_name), branch: str(cfg.production_branch) } : null,
    latestDeployment: dep ? { url: str(dep.url), createdOn: str(dep.created_on), trigger: str(trig.type), branch: str(meta.branch), commitMessage: str(meta.commit_message) } : null,
  };
}

export class CloudflareClient {
  constructor(private token: string, private accountId: string, private fetchFn: FetchLike = fetch) {}

  async listPagesProjects(): Promise<PagesProject[]> {
    const id = this.accountId.trim();
    if (!/^[a-f0-9]{32}$/i.test(id)) throw new IntegrationError('Cloudflare: o ID da conta (CLOUDFLARE_ACCOUNT_ID) deve ter 32 caracteres (letras a–f e números).');
    const out: PagesProject[] = [];
    for (let page = 1; page <= 10; page++) {
      const body = await requestJson(this.fetchFn, 'Cloudflare', `${CLOUDFLARE_API}/accounts/${id}/pages/projects?page=${page}&per_page=10`, {
        headers: { Authorization: `Bearer ${this.token.trim()}` },
      }) as { success?: boolean; result?: unknown[]; result_info?: { total_pages?: number } } | null;
      if (!body?.success || !Array.isArray(body.result)) throw new IntegrationError('Cloudflare: resposta inesperada ao listar os projetos do Pages.');
      out.push(...body.result.map((p) => mapProject(p as Record<string, unknown>)));
      if (!body.result_info?.total_pages || page >= body.result_info.total_pages) break;
    }
    return out;
  }

  async test(): Promise<{ message: string; details: Record<string, unknown> }> {
    const projects = await this.listPagesProjects();
    const describe = (p: PagesProject) => p.source
      ? `${p.name}: repositório ${p.source.type} ${[p.source.owner, p.source.repo].filter(Boolean).join('/')}`
      : `${p.name}: envio direto (sem repositório ligado)`;
    return {
      message: projects.length ? `Conectado. ${projects.length} projeto(s) no Pages — ${projects.map(describe).join('; ')}.` : 'Conectado, mas a conta não tem projetos no Cloudflare Pages.',
      details: { projects },
    };
  }
}
