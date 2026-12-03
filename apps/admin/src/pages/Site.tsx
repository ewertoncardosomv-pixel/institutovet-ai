import { useCallback, useEffect, useMemo, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { api, type ProviderInfo } from '../lib/api';
import { useAuth } from '../lib/auth';
import { fmtDateTime, fmtNumber } from '../lib/format';

interface Snapshot {
  id: string; kind: 'crawl' | 'edit'; base_url: string; parent_id: string | null; note: string; files: number; bytes: number;
  created_at: string; exported_at: string | null; created_by_name: string | null; open_changes?: number; approved_changes?: number;
  warnings?: string[]; broken?: { url: string; status: number | string; from: string[] }[];
}
type Severity = 'erro' | 'aviso' | 'info';
interface Issue { code: string; severity: Severity; message: string }
interface PageAudit { path: string; url: string; title: string; description: string; h1: string[]; words: number; issues: Issue[] }
interface Change {
  id: string; path: string; field: 'title' | 'description'; before_value: string; after_value: string; reason: string;
  status: 'proposed' | 'approved' | 'rejected' | 'applied'; created_by: string; created_by_name: string | null; created_at: string;
  reviewed_by_name: string | null; review_note: string; applied_snapshot_id: string | null; ai_request_id: string | null;
}
interface Detail {
  snapshot: Snapshot; files: { path: string; type: string; size: number }[];
  audit: { pages: PageAudit[]; siteIssues: Issue[]; counts: Record<Severity, number> }; changes: Change[];
}

const KIND = { crawl: 'Cópia do site publicado', edit: 'Com alterações aprovadas' };
const SEV: Record<Severity, { label: string; cls: string }> = { erro: { label: 'Erro', cls: 'bad' }, aviso: { label: 'Aviso', cls: 'warn' }, info: { label: 'Dica', cls: 'neutral' } };
const CHANGE: Record<Change['status'], { label: string; cls: string }> = {
  proposed: { label: 'Aguardando aprovação', cls: 'warn' }, approved: { label: 'Aprovada', cls: 'good' },
  rejected: { label: 'Recusada', cls: 'bad' }, applied: { label: 'Aplicada em nova versão', cls: 'neutral' },
};
const fmtSize = (b: number) => (b > 1048576 ? `${fmtNumber(Math.round(b / 104857.6) / 10)} MB` : `${fmtNumber(Math.max(1, Math.round(b / 1024)))} KB`);

export function SitePage() {
  const { can } = useAuth();
  const navigate = useNavigate();
  const [data, setData] = useState<{ siteUrl: string; snapshots: Snapshot[] } | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(() => api<{ siteUrl: string; snapshots: Snapshot[] }>('/site').then(setData).catch((e) => setError(e.message)), []);
  useEffect(() => { load(); }, [load]);

  const crawl = async () => {
    setBusy(true);
    setError(null);
    try {
      const r = await api<{ snapshot: Snapshot }>('/site/snapshots', { method: 'POST' });
      navigate(`/site/${r.snapshot.id}`);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="stack">
      <div className="page-head">
        <div>
          <h1>Site e SEO</h1>
          <p>Cópia com versões do site publicado no Cloudflare Pages, auditoria de SEO e melhorias sugeridas pelas IAs. <strong>Nada vai ao ar sozinho:</strong> as alterações são aprovadas aqui e o pacote aprovado é publicado por você no Cloudflare.</p>
        </div>
        {can('site.manage') && <button className="primary" type="button" onClick={crawl} disabled={busy}>{busy ? 'Copiando o site… (até 1 minuto)' : 'Copiar o site publicado agora'}</button>}
      </div>
      {error && <div className="alert error">{error}</div>}
      {data && (
        <div className="alert info small">
          Site: <a href={data.siteUrl} target="_blank" rel="noopener noreferrer">{data.siteUrl}</a>. Segundo o Cloudflare, ele é publicado por <strong>envio direto</strong> (sem repositório), então esta cópia passa a ser a referência para as melhorias.
          A cópia lê só as páginas públicas; arquivos internos do Cloudflare (_redirects, _headers, funções), se existirem, não aparecem.
        </div>
      )}
      <div className="card table-wrap">
        <h2>Versões do site</h2>
        <table>
          <thead><tr><th>Data</th><th>Tipo</th><th className="num">Arquivos</th><th className="num">Tamanho</th><th className="num">Alterações abertas</th><th>Pacote baixado</th></tr></thead>
          <tbody>
            {!data && <tr><td colSpan={6} className="empty">Carregando…</td></tr>}
            {data?.snapshots.length === 0 && <tr><td colSpan={6} className="empty">Nenhuma cópia ainda. Clique em "Copiar o site publicado agora".</td></tr>}
            {data?.snapshots.map((s) => (
              <tr key={s.id}>
                <td style={{ whiteSpace: 'nowrap' }}><Link to={`/site/${s.id}`}>{fmtDateTime(s.created_at)}</Link></td>
                <td>{KIND[s.kind]}{s.note && s.kind === 'edit' ? <div className="small text-2">{s.note}</div> : null}</td>
                <td className="num">{s.files}</td>
                <td className="num">{fmtSize(Number(s.bytes))}</td>
                <td className="num">{s.open_changes || '—'}</td>
                <td className="small text-2">{s.exported_at ? fmtDateTime(s.exported_at) : '—'}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

export function SiteSnapshotPage() {
  const { id } = useParams();
  const { can, user } = useAuth();
  const navigate = useNavigate();
  const [d, setD] = useState<Detail | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [msg, setMsg] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [providers, setProviders] = useState<ProviderInfo[]>([]);
  const [provider, setProvider] = useState('');
  const [open, setOpen] = useState<string | null>(null);
  const [onlyProblems, setOnlyProblems] = useState(true);

  const load = useCallback(() => api<Detail>(`/site/snapshots/${id}`).then((r) => { setD(r); setError(null); }).catch((e) => setError(e.message)), [id]);
  useEffect(() => { setD(null); setSelected(new Set()); load(); }, [load]);
  useEffect(() => {
    if (!can('ai.use')) return;
    api<{ providers: ProviderInfo[] }>('/ai/providers').then((r) => {
      setProviders(r.providers);
      const conf = r.providers.filter((p) => p.configured);
      setProvider(conf.find((p) => p.id === 'anthropic')?.id ?? conf[0]?.id ?? '');
    }).catch(() => {});
  }, [can]);

  const run = async (fn: () => Promise<string | void>) => {
    setBusy(true);
    setError(null);
    setMsg(null);
    try {
      const m = await fn();
      if (m) setMsg(m);
      await load();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const pages = useMemo(() => {
    const list = d?.audit.pages ?? [];
    return onlyProblems ? list.filter((p) => p.issues.some((i) => i.severity !== 'info')) : list;
  }, [d, onlyProblems]);

  if (!d) return error ? <div className="alert error">{error}</div> : <p className="muted">Carregando…</p>;
  const s = d.snapshot;
  const proposed = d.changes.filter((c) => c.status === 'proposed');
  const approved = d.changes.filter((c) => c.status === 'approved');
  const closed = d.changes.filter((c) => c.status === 'rejected' || c.status === 'applied');
  const urlOf = (path: string) => d.audit.pages.find((p) => p.path === path)?.url ?? `/${path}`;

  const suggest = () => run(async () => {
    const r = await api<{ results: { path: string; ok: boolean; message: string }[] }>(`/site/snapshots/${id}/suggest`, { method: 'POST', body: { paths: [...selected], provider } });
    setSelected(new Set());
    return r.results.map((x) => `${urlOf(x.path)}: ${x.message}`).join(' · ');
  });
  const review = (c: Change, action: 'approve' | 'reject') => {
    let note = '';
    if (action === 'reject') {
      note = window.prompt('Motivo da recusa:') ?? '';
      if (!note.trim()) return;
    }
    run(async () => { await api(`/site/changes/${c.id}/review`, { method: 'POST', body: { action, note } }); });
  };
  const apply = () => run(async () => {
    const r = await api<{ snapshot: Snapshot }>(`/site/snapshots/${id}/apply`, { method: 'POST' });
    navigate(`/site/${r.snapshot.id}`);
  });

  return (
    <div className="stack">
      <div className="page-head">
        <div>
          <p className="small" style={{ margin: 0 }}><Link to="/site">← Site e SEO</Link></p>
          <h1>{KIND[s.kind]}</h1>
          <div className="row small text-2">
            <span>{fmtDateTime(s.created_at)}{s.created_by_name ? ` · ${s.created_by_name}` : ''}</span>
            <span>{s.files} arquivos · {fmtSize(Number(s.bytes))}</span>
            {s.parent_id && <Link to={`/site/${s.parent_id}`}>versão de origem</Link>}
          </div>
          {s.kind === 'edit' && <p className="small" style={{ margin: '4px 0 0' }}>{s.note}</p>}
        </div>
        <a className="btn primary" href={`/api/site/snapshots/${s.id}/export`} onClick={() => setTimeout(load, 1500)}>Baixar pacote para publicar (.zip)</a>
      </div>

      {error && <div className="alert error">{error}</div>}
      {msg && <div className="alert success small">{msg}</div>}

      <div className="card">
        <h2>Como publicar esta versão</h2>
        <ol className="small" style={{ margin: 0, paddingLeft: 18 }}>
          <li>Baixe o pacote (.zip) desta versão no botão acima.</li>
          <li>No Cloudflare, abra <strong>Workers e Pages</strong> → <strong>institutovet-site</strong> → <strong>Criar implantação</strong> (Create deployment) e envie o .zip.</li>
          <li>Confira o site no ar. Se algo der errado, o Cloudflare permite voltar à implantação anterior com um clique ("Rollback").</li>
        </ol>
        <p className="small text-2" style={{ marginBottom: 0 }}>A publicação automática pelo sistema pode ser ligada depois, com um token do Cloudflare com permissão de edição e sempre exigindo aprovação.</p>
      </div>

      <div className="grid grid-4">
        <div className="card"><div className="stat-label">Páginas</div><div className="stat-value">{d.audit.pages.length}</div></div>
        <div className="card"><div className="stat-label">Erros de SEO</div><div className="stat-value" style={{ color: d.audit.counts.erro ? 'var(--critical)' : undefined }}>{d.audit.counts.erro}</div></div>
        <div className="card"><div className="stat-label">Avisos</div><div className="stat-value">{d.audit.counts.aviso}</div></div>
        <div className="card"><div className="stat-label">Dicas</div><div className="stat-value">{d.audit.counts.info}</div></div>
      </div>

      {d.audit.siteIssues.length > 0 && (
        <div className="card">
          <h2>Problemas gerais do site</h2>
          <ul className="small" style={{ margin: 0, paddingLeft: 18 }}>
            {d.audit.siteIssues.map((i) => <li key={i.message}><span className={`badge ${SEV[i.severity].cls}`}>{SEV[i.severity].label}</span> {i.message}</li>)}
          </ul>
        </div>
      )}

      {(proposed.length > 0 || approved.length > 0) && (
        <div className="card">
          <div className="row" style={{ marginBottom: 8 }}>
            <h2 style={{ margin: 0 }}>Alterações para aprovar</h2>
            <span className="spacer" />
            {can('site.approve') && approved.length > 0 && (
              <button className="primary" type="button" onClick={apply} disabled={busy}>Gerar nova versão com {approved.length} alteração(ões) aprovada(s)</button>
            )}
          </div>
          <p className="small text-2" style={{ marginTop: 0 }}>A nova versão é criada à parte: esta continua igual. Depois, baixe o pacote da nova versão para publicar.</p>
          {[...proposed, ...approved].map((c) => (
            <ChangeCard key={c.id} c={c} url={urlOf(c.path)} canReview={can('site.approve') && c.status === 'proposed' && (c.created_by !== user?.id || !!user?.isSuperadmin)}
              selfProposed={c.created_by === user?.id && !user?.isSuperadmin} onReview={review} busy={busy} />
          ))}
        </div>
      )}

      <div className="card table-wrap">
        <div className="row" style={{ marginBottom: 8 }}>
          <h2 style={{ margin: 0 }}>Auditoria de SEO por página</h2>
          <span className="spacer" />
          <label className="row small" style={{ margin: 0 }}><input type="checkbox" checked={onlyProblems} onChange={(e) => setOnlyProblems(e.target.checked)} style={{ width: 'auto' }} /> Só páginas com erro ou aviso</label>
        </div>
        {can('site.manage') && can('ai.use') && (
          <div className="row" style={{ marginBottom: 10 }}>
            <span className="small text-2">Marque até 10 páginas e peça à IA um título e uma descrição melhores (baseados só no conteúdo da página):</span>
            <select value={provider} onChange={(e) => setProvider(e.target.value)} style={{ width: 'auto' }} aria-label="IA">
              {providers.map((p) => <option key={p.id} value={p.id} disabled={!p.configured}>{p.label}{p.configured ? '' : ' (sem chave)'}</option>)}
            </select>
            <button type="button" className="primary" onClick={suggest} disabled={busy || selected.size === 0 || !provider}>{busy ? 'Pedindo…' : `Sugerir para ${selected.size} página(s)`}</button>
          </div>
        )}
        <table>
          <thead><tr><th></th><th>Página</th><th>Título</th><th className="num">Palavras</th><th>Problemas</th></tr></thead>
          <tbody>
            {pages.length === 0 && <tr><td colSpan={5} className="empty">Nenhuma página com erro ou aviso.</td></tr>}
            {pages.map((p) => {
              const worst = (['erro', 'aviso', 'info'] as Severity[]).find((sv) => p.issues.some((i) => i.severity === sv));
              return (
                <tr key={p.path}>
                  <td><input type="checkbox" style={{ width: 'auto' }} aria-label={`Selecionar ${p.url}`} checked={selected.has(p.path)} disabled={!selected.has(p.path) && selected.size >= 10}
                    onChange={(e) => setSelected((cur) => { const n = new Set(cur); if (e.target.checked) n.add(p.path); else n.delete(p.path); return n; })} /></td>
                  <td className="small"><a href={new URL(p.url, s.base_url).href} target="_blank" rel="noopener noreferrer">{p.url}</a></td>
                  <td className="small">{p.title || <span className="muted">(sem título)</span>}{p.description ? null : <div className="small" style={{ color: 'var(--critical)' }}>sem meta descrição</div>}</td>
                  <td className="num">{p.words}</td>
                  <td className="small">
                    {p.issues.length === 0 ? <span className="badge good">OK</span> : (
                      <button type="button" className="link" onClick={() => setOpen(open === p.path ? null : p.path)}>
                        {worst && <span className={`badge ${SEV[worst].cls}`}>{p.issues.length} item(ns)</span>} {open === p.path ? 'ocultar' : 'ver'}
                      </button>
                    )}
                    {open === p.path && <ul style={{ margin: '6px 0 0', paddingLeft: 16 }}>{p.issues.map((i) => <li key={i.code + i.message}><strong>{SEV[i.severity].label}:</strong> {i.message}</li>)}</ul>}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>

      {closed.length > 0 && (
        <details className="card">
          <summary><strong>Histórico de alterações ({closed.length})</strong></summary>
          {closed.map((c) => <ChangeCard key={c.id} c={c} url={urlOf(c.path)} canReview={false} selfProposed={false} onReview={review} busy={busy} />)}
        </details>
      )}

      {(s.warnings?.length ?? 0) > 0 && (
        <div className="alert info small">
          <strong>Observações da cópia</strong>
          <ul style={{ margin: '6px 0 0', paddingLeft: 18 }}>{s.warnings!.map((w) => <li key={w}>{w}</li>)}</ul>
        </div>
      )}

      <details className="card">
        <summary><strong>Arquivos desta versão ({d.files.length})</strong></summary>
        <div className="table-wrap">
          <table>
            <thead><tr><th>Arquivo</th><th>Tipo</th><th className="num">Tamanho</th><th></th></tr></thead>
            <tbody>
              {d.files.map((f) => (
                <tr key={f.path}>
                  <td className="mono small">{f.path}</td><td className="small text-2">{f.type.split(';')[0]}</td><td className="num">{fmtSize(f.size)}</td>
                  <td className="small">{/^(text\/|application\/(json|xml|javascript))/.test(f.type) && <a href={`/api/site/snapshots/${s.id}/source?path=${encodeURIComponent(f.path)}`} target="_blank" rel="noopener noreferrer">ver código</a>}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </details>
    </div>
  );
}

function ChangeCard({ c, url, canReview, selfProposed, onReview, busy }: {
  c: Change; url: string; canReview: boolean; selfProposed: boolean; onReview: (c: Change, a: 'approve' | 'reject') => void; busy: boolean;
}) {
  const limit = c.field === 'title' ? 60 : 160;
  return (
    <div className="change-card">
      <div className="row small">
        <strong>{url}</strong> · {c.field === 'title' ? 'Título' : 'Meta descrição'}
        <span className={`badge ${CHANGE[c.status].cls}`}>{CHANGE[c.status].label}</span>
        <span className="text-2">{c.ai_request_id ? 'sugestão da IA' : `proposta de ${c.created_by_name ?? '—'}`} · {fmtDateTime(c.created_at)}</span>
      </div>
      <div className="grid grid-2" style={{ gap: 8, marginTop: 6 }}>
        <div className="change-before"><span className="muted small">Atual</span><div>{c.before_value || <span className="muted">(vazio)</span>}</div></div>
        <div className="change-after"><span className="muted small">Proposto · {c.after_value.length}/{limit} caracteres</span><div>{c.after_value}</div></div>
      </div>
      {c.reason && <p className="small text-2" style={{ margin: '6px 0 0' }}>Motivo: {c.reason}</p>}
      {c.review_note && <p className="small" style={{ margin: '6px 0 0' }}>Decisão{c.reviewed_by_name ? ` de ${c.reviewed_by_name}` : ''}: {c.review_note}</p>}
      {c.status === 'applied' && c.applied_snapshot_id && <p className="small" style={{ margin: '6px 0 0' }}><Link to={`/site/${c.applied_snapshot_id}`}>ver versão com esta alteração</Link></p>}
      {canReview && (
        <div className="row" style={{ marginTop: 8 }}>
          <button type="button" className="primary" onClick={() => onReview(c, 'approve')} disabled={busy}>Aprovar</button>
          <button type="button" onClick={() => onReview(c, 'reject')} disabled={busy}>Recusar</button>
        </div>
      )}
      {c.status === 'proposed' && selfProposed && <p className="small text-2" style={{ margin: '6px 0 0' }}>Você propôs esta alteração; outra pessoa com permissão precisa aprovar.</p>}
    </div>
  );
}
