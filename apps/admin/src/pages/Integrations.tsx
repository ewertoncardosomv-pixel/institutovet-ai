import { useEffect, useState } from 'react';
import { api } from '../lib/api';
import { fmtDateTime } from '../lib/format';

interface PagesProject {
  name: string; subdomain: string | null; domains: string[]; productionBranch: string | null; createdOn: string | null;
  source: { type: string; owner: string | null; repo: string | null; branch: string | null } | null;
  latestDeployment: { url: string | null; createdOn: string | null; trigger: string | null; branch: string | null; commitMessage: string | null } | null;
}
interface TestResult { ok: boolean; message: string; details: { projects?: PagesProject[]; salesShape?: unknown } | null; tested_at: string; tested_by_name: string | null }
interface Integration { name: 'hotmart' | 'cloudflare' | 'buffer'; configured: boolean; lastTest: TestResult | null }

const INFO = {
  hotmart: {
    title: 'Hotmart',
    what: 'Vendas de cursos e eBooks. Primeiro passo: confirmar o acesso à API. Depois, o sistema passa a importar produtos e vendas para os relatórios e a inteligência comercial.',
    vars: ['HOTMART_CLIENT_ID', 'HOTMART_CLIENT_SECRET', 'HOTMART_BASIC'],
    how: [
      'Entre na Hotmart com a conta de produtor do InstitutoVet.',
      'Vá em Ferramentas → Credenciais Developers (Hotmart Developers) e clique em "Criar credencial", tipo API Hotmart.',
      'Copie os três valores mostrados: Client ID, Client Secret e Basic.',
    ],
  },
  cloudflare: {
    title: 'Cloudflare Pages (site)',
    what: 'Mostra os projetos do site no Cloudflare Pages e de onde vêm os arquivos (repositório no GitHub ou envio direto). Só leitura: nada é alterado no site.',
    vars: ['CLOUDFLARE_API_TOKEN', 'CLOUDFLARE_ACCOUNT_ID'],
    how: [
      'Entre no painel do Cloudflare (dash.cloudflare.com).',
      'Clique no ícone de perfil → "Meu perfil" → "Tokens de API" → "Criar token" → "Criar token personalizado".',
      'Em Permissões escolha: Conta → Cloudflare Pages → Ler. Crie e copie o token (ele só aparece uma vez).',
      'O ID da conta (32 letras e números) aparece na página inicial da conta, à direita, ou na barra de endereço depois de /dash.cloudflare.com/.',
    ],
  },
  buffer: {
    title: 'Buffer (redes sociais)',
    what: 'Publica nas redes os posts do calendário de Marketing com texto aprovado. O Buffer publica no horário marcado, mesmo com este computador desligado. O teste lista as redes conectadas no Buffer.',
    vars: ['BUFFER_API_KEY'],
    how: [
      'Entre no Buffer (publish.buffer.com) e conecte as redes em Settings → Channels.',
      'Confirme o seu e-mail (o Buffer só libera a chave depois disso).',
      'Vá em Settings → API → Personal Access → "New Key". Crie e copie a chave (ela só aparece uma vez).',
    ],
  },
} as const;

export function IntegrationsPage() {
  const [items, setItems] = useState<Integration[] | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = () => api<{ integrations: Integration[] }>('/integrations').then((r) => setItems(r.integrations)).catch((e) => setError(e.message));
  useEffect(() => { load(); }, []);

  const test = async (name: string) => {
    setBusy(name);
    setError(null);
    try {
      await api(`/integrations/${name}/test`, { method: 'POST' });
      await load();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(null);
    }
  };

  return (
    <div className="stack">
      <div className="page-head">
        <div>
          <h1>Integrações</h1>
          <p>Conexões com serviços externos. As chaves ficam só no arquivo <span className="mono">.env</span> do servidor (abra com <strong>EDITAR-CHAVES.bat</strong> e depois rode <strong>REINICIAR.bat</strong>). Nunca cole chaves aqui no painel nem em conversas.</p>
        </div>
      </div>
      {error && <div className="alert error">{error}</div>}
      {!items && !error && <p className="muted">Carregando…</p>}
      {items?.map((it) => {
        const info = INFO[it.name];
        const t = it.lastTest;
        return (
          <div className="card" key={it.name}>
            <div className="row" style={{ marginBottom: 6 }}>
              <h2 style={{ margin: 0 }}>{info.title}</h2>
              <span className={`badge ${it.configured ? 'good' : 'neutral'}`}>{it.configured ? '● Chaves no .env' : '○ Sem chaves'}</span>
              {t && <span className={`badge ${t.ok ? 'good' : 'bad'}`}>{t.ok ? '✓ Último teste OK' : '✕ Último teste falhou'}</span>}
              <span className="spacer" />
              <button type="button" className="primary" disabled={!it.configured || busy !== null} onClick={() => test(it.name)}>{busy === it.name ? 'Testando…' : 'Testar conexão'}</button>
            </div>
            <p className="small text-2" style={{ marginTop: 0 }}>{info.what}</p>

            {!it.configured && (
              <div className="alert info small">
                <strong>Como configurar</strong>
                <ol style={{ margin: '6px 0', paddingLeft: 18 }}>
                  {info.how.map((h) => <li key={h}>{h}</li>)}
                  <li>Abra <strong>EDITAR-CHAVES.bat</strong> e cole cada valor depois do sinal de igual: {info.vars.map((v, i) => <span key={v}>{i > 0 && ', '}<span className="mono">{v}=</span></span>)}. Salve e rode <strong>REINICIAR.bat</strong>.</li>
                </ol>
              </div>
            )}

            {t && (
              <div className={`alert ${t.ok ? 'success' : 'error'} small`}>
                {t.message}
                <div className="text-2" style={{ marginTop: 4 }}>Testado em {fmtDateTime(t.tested_at)}{t.tested_by_name ? ` por ${t.tested_by_name}` : ''}.</div>
              </div>
            )}

            {it.name === 'cloudflare' && t?.ok && t.details?.projects && t.details.projects.length > 0 && (
              <div className="table-wrap">
                <table>
                  <thead><tr><th>Projeto</th><th>Endereço</th><th>De onde vêm os arquivos</th><th>Última publicação</th></tr></thead>
                  <tbody>
                    {t.details.projects.map((p) => (
                      <tr key={p.name}>
                        <td><strong>{p.name}</strong></td>
                        <td className="small">{[p.subdomain, ...p.domains.filter((d) => d !== p.subdomain)].filter(Boolean).map((d) => <div key={d}><a href={`https://${d}`} target="_blank" rel="noopener noreferrer">{d}</a></div>)}</td>
                        <td className="small">{p.source
                          ? <>Repositório <strong>{p.source.type}</strong>: <span className="mono">{[p.source.owner, p.source.repo].filter(Boolean).join('/')}</span>{p.source.branch ? <> (ramo {p.source.branch})</> : null}</>
                          : <>Envio direto (pelo painel do Cloudflare ou Wrangler), sem repositório ligado</>}</td>
                        <td className="small text-2">{p.latestDeployment ? <>{fmtDateTime(p.latestDeployment.createdOn)}{p.latestDeployment.trigger ? ` · ${p.latestDeployment.trigger}` : ''}{p.latestDeployment.commitMessage ? ` · "${p.latestDeployment.commitMessage}"` : ''}</> : '—'}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}

            {it.name === 'hotmart' && t?.ok && t.details?.salesShape !== undefined && (
              <details>
                <summary className="small">Estrutura dos dados de vendas recebidos (só nomes dos campos, sem dados de compradores)</summary>
                <pre className="output small" style={{ maxHeight: 360, overflow: 'auto' }}>{JSON.stringify(t.details.salesShape, null, 2)}</pre>
              </details>
            )}
          </div>
        );
      })}
    </div>
  );
}
