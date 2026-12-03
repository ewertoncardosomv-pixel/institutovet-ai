import { useCallback, useEffect, useMemo, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { api, type ProviderInfo } from '../lib/api';
import { useAuth } from '../lib/auth';
import { fmtDateTime } from '../lib/format';
import {
  REVIEW_LABEL, STATUS_INFO, TYPE_LABEL, downloadText, pendingMarkers, renderMarkdown, seoChecks, toMarkdownFile,
  type ContentItem, type ContentType,
} from '../lib/content';

interface Detail {
  item: ContentItem;
  revisions: { version: number; created_at: string; edited_by_name: string | null }[];
  reviews: { action: string; from_status: string; to_status: string; version: number; note: string | null; created_at: string; user_name: string | null }[];
}
type Editable = Pick<ContentItem, 'type' | 'title' | 'slug' | 'body' | 'excerpt' | 'seo_title' | 'seo_description' | 'focus_keyword'>;
const EDIT_FIELDS: (keyof Editable)[] = ['type', 'title', 'slug', 'body', 'excerpt', 'seo_title', 'seo_description', 'focus_keyword'];
type Dialog = null | 'approve' | 'request_changes' | 'reject' | 'publish';

export function ContentEditorPage() {
  const { id } = useParams();
  const { can } = useAuth();
  const [data, setData] = useState<Detail | null>(null);
  const [form, setForm] = useState<Editable | null>(null);
  const [tab, setTab] = useState<'edit' | 'preview'>('edit');
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ type: 'error' | 'success' | 'info'; text: string } | null>(null);
  const [dialog, setDialog] = useState<Dialog>(null);
  const [note, setNote] = useState('');
  const [factsChecked, setFactsChecked] = useState(false);
  const [url, setUrl] = useState('');
  const [providers, setProviders] = useState<ProviderInfo[]>([]);
  const [seoProvider, setSeoProvider] = useState('');
  const [suggestion, setSuggestion] = useState<Partial<Editable> | null>(null);
  const [revisionView, setRevisionView] = useState<{ version: number; body: string } | null>(null);

  const load = useCallback(async () => {
    const d = await api<Detail>(`/content/${id}`);
    setData(d);
    setForm(Object.fromEntries(EDIT_FIELDS.map((f) => [f, d.item[f]])) as Editable);
  }, [id]);

  useEffect(() => { load().catch((e) => setMsg({ type: 'error', text: e.message })); }, [load]);
  useEffect(() => {
    api<{ providers: ProviderInfo[] }>('/ai/providers').then((r) => {
      const ok = r.providers.filter((p) => p.configured);
      setProviders(ok);
      setSeoProvider(ok.find((p) => p.id === 'anthropic')?.id ?? ok[0]?.id ?? '');
    }).catch(() => {});
  }, []);

  const item = data?.item;
  const dirty = useMemo(() => !!item && !!form && EDIT_FIELDS.some((f) => form[f] !== item[f]), [item, form]);
  const checks = useMemo(() => (form ? seoChecks(form) : []), [form]);
  const markers = useMemo(() => pendingMarkers(form?.body ?? ''), [form]);
  const preview = useMemo(() => (form && tab === 'preview' ? renderMarkdown(form.body) : ''), [form, tab]);

  // Avisa antes de sair com alterações não salvas.
  useEffect(() => {
    if (!dirty) return;
    const h = (e: BeforeUnloadEvent) => { e.preventDefault(); };
    window.addEventListener('beforeunload', h);
    return () => window.removeEventListener('beforeunload', h);
  }, [dirty]);

  if (!data || !form || !item) return msg ? <div className="alert error">{msg.text}</div> : <p className="muted">Carregando…</p>;

  const editableStatus = item.status === 'draft' || item.status === 'approved' || item.status === 'published';
  const readOnly = !can('content.edit') || !editableStatus;
  const set = <K extends keyof Editable>(k: K, v: Editable[K]) => setForm({ ...form, [k]: v });

  const save = async () => {
    setBusy(true); setMsg(null);
    try {
      const r = await api<{ item: ContentItem; approvalInvalidated?: boolean }>(`/content/${id}`, { method: 'PATCH', body: { version: item.version, ...form } });
      await load();
      setMsg({ type: r.approvalInvalidated ? 'info' : 'success', text: r.approvalInvalidated ? 'Salvo. Como já estava aprovado, voltou para rascunho e precisa de nova aprovação.' : `Salvo (versão ${r.item.version}).` });
    } catch (e) {
      setMsg({ type: 'error', text: (e as Error).message });
    } finally {
      setBusy(false);
    }
  };

  const act = async (action: string, body: Record<string, unknown> = {}) => {
    setBusy(true); setMsg(null);
    try {
      await api(`/content/${id}/${action}`, { method: 'POST', body });
      setDialog(null); setNote(''); setFactsChecked(false); setUrl('');
      await load();
      setMsg({ type: 'success', text: REVIEW_LABEL[action] ? `${REVIEW_LABEL[action]}: feito.` : 'Feito.' });
    } catch (e) {
      setMsg({ type: 'error', text: (e as Error).message });
    } finally {
      setBusy(false);
    }
  };

  const suggestSeo = async () => {
    if (dirty) { setMsg({ type: 'info', text: 'Salve o texto antes de pedir sugestões, para a IA ler a versão atual.' }); return; }
    setBusy(true); setMsg(null); setSuggestion(null);
    try {
      const r = await api<{ suggestion: Partial<Editable> }>(`/content/${id}/seo-suggest`, { method: 'POST', body: { provider: seoProvider } });
      setSuggestion(r.suggestion);
    } catch (e) {
      setMsg({ type: 'error', text: (e as Error).message });
    } finally {
      setBusy(false);
    }
  };

  const viewRevision = async (version: number) => {
    const r = await api<{ snapshot: Editable }>(`/content/${id}/revisions/${version}`);
    setRevisionView({ version, body: r.snapshot.body });
  };

  const counter = (n: number, min: number, max: number) => (
    <span className="small" style={{ float: 'right', color: n === 0 ? 'var(--muted)' : n < min || n > max ? 'var(--warning-text)' : 'var(--good)' }}>{n}/{max}</span>
  );
  const exportable = item.status === 'approved' || item.status === 'published';
  const status = STATUS_INFO[item.status];

  return (
    <div className="stack">
      <p className="small"><Link to="/conteudos">← Conteúdos</Link></p>

      <div className="card">
        <div className="row">
          <span className={`badge ${status.cls}`}>{status.label}</span>
          <span className="small text-2">versão {item.version}{item.approved_version ? ` · aprovada a versão ${item.approved_version}` : ''}</span>
          {item.source_request_id && <Link className="small" to={`/historico/${item.source_request_id}`}>origem: solicitação às IAs</Link>}
          {item.catalog_item_id && <Link className="small" to={`/catalogo/${item.catalog_item_id}`}>curso/eBook de origem</Link>}
          <span className="spacer" />
          {dirty && <span className="small" style={{ color: 'var(--warning-text)' }}>Alterações não salvas</span>}
          {!readOnly && <button className="primary" onClick={save} disabled={busy || !dirty}>{busy && dirty ? 'Salvando…' : 'Salvar'}</button>}
          {item.status === 'draft' && can('content.edit') && (
            <button onClick={() => act('submit')} disabled={busy || dirty} title={dirty ? 'Salve antes de enviar' : ''}>Enviar para aprovação</button>
          )}
          {item.status === 'in_review' && can('content.approve') && (
            <>
              <button className="primary" onClick={() => setDialog('approve')} disabled={busy}>Aprovar</button>
              <button onClick={() => setDialog('request_changes')} disabled={busy}>Pedir ajustes</button>
              <button onClick={() => setDialog('reject')} disabled={busy}>Recusar</button>
            </>
          )}
          {item.status === 'approved' && can('content.approve') && <button onClick={() => setDialog('publish')} disabled={busy}>Marcar como publicado</button>}
          {item.status === 'rejected' && can('content.edit') && <button onClick={() => act('reopen')} disabled={busy}>Reabrir como rascunho</button>}
        </div>

        {item.status === 'in_review' && !can('content.approve') && <p className="small text-2" style={{ margin: '10px 0 0' }}>Aguardando a aprovação de alguém com permissão. Enquanto isso, o texto fica travado.</p>}
        {(item.status === 'approved' || item.status === 'published') && can('content.edit') && (
          <p className="small text-2" style={{ margin: '10px 0 0' }}>Se você editar e salvar, a aprovação deixa de valer e o conteúdo volta para rascunho.</p>
        )}
        {item.status === 'published' && item.published_url && (
          <p className="small" style={{ margin: '10px 0 0' }}>Publicado em <a href={item.published_url} target="_blank" rel="noreferrer noopener">{item.published_url}</a> · {fmtDateTime(item.published_at)}</p>
        )}

        {dialog && (
          <div className="dialog-box">
            {dialog === 'approve' && (
              <>
                <h3>Aprovar a versão {item.version}</h3>
                {markers.total > 0 && (
                  <div className="alert error small">
                    O texto ainda tem {markers.text}.
                    Não é possível aprovar assim: use "Pedir ajustes" para que cada ponto seja conferido e a marcação removida.
                  </div>
                )}
                <label className="checkbox">
                  <input type="checkbox" checked={factsChecked} onChange={(e) => setFactsChecked(e.target.checked)} />
                  Li o conteúdo e conferi fatos, doses, indicações e referências. Ele pode ser usado em nome do InstitutoVet.
                </label>
              </>
            )}
            {dialog === 'request_changes' && <h3>Pedir ajustes</h3>}
            {dialog === 'reject' && <h3>Recusar</h3>}
            {dialog === 'publish' && (
              <>
                <h3>Marcar como publicado</h3>
                <div className="field"><label>Endereço onde foi publicado</label><input placeholder="https://..." value={url} onChange={(e) => setUrl(e.target.value)} /></div>
              </>
            )}
            {dialog !== 'publish' && (
              <div className="field">
                <label>{dialog === 'approve' ? 'Observação (opcional)' : 'O que precisa mudar (obrigatório)'}</label>
                <textarea style={{ minHeight: 70 }} value={note} onChange={(e) => setNote(e.target.value)} />
              </div>
            )}
            <div className="row">
              <button className="primary" disabled={busy || (dialog === 'approve' && (!factsChecked || markers.total > 0)) || ((dialog === 'request_changes' || dialog === 'reject') && !note.trim()) || (dialog === 'publish' && !url.trim())}
                onClick={() => act(dialog, dialog === 'approve' ? { factsChecked, note: note || undefined } : dialog === 'publish' ? { url } : { note })}>
                Confirmar
              </button>
              <button onClick={() => { setDialog(null); setNote(''); setFactsChecked(false); }}>Cancelar</button>
            </div>
          </div>
        )}
      </div>

      {msg && <div className={`alert ${msg.type}`}>{msg.text}</div>}

      <div className="editor-grid">
        <div className="stack">
          <div className="card">
            <div className="grid" style={{ gridTemplateColumns: '1fr 220px' }}>
              <div className="field">
                <label htmlFor="title">Título</label>
                <input id="title" value={form.title} disabled={readOnly} onChange={(e) => set('title', e.target.value)} />
              </div>
              <div className="field">
                <label htmlFor="type">Tipo</label>
                <select id="type" value={form.type} disabled={readOnly} onChange={(e) => set('type', e.target.value as ContentType)}>
                  {Object.entries(TYPE_LABEL).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
                </select>
              </div>
            </div>
            <div className="row" style={{ marginBottom: 8 }}>
              <div className="segmented" style={{ marginBottom: 0 }}>
                <button className={tab === 'edit' ? 'on' : ''} onClick={() => setTab('edit')}>Texto</button>
                <button className={tab === 'preview' ? 'on' : ''} onClick={() => setTab('preview')}>Pré-visualizar</button>
              </div>
              <span className="spacer" />
              <span className="small muted">Formato Markdown: ## subtítulo, **negrito**, - lista</span>
            </div>
            {tab === 'edit'
              ? <textarea className="body-editor" value={form.body} disabled={readOnly} onChange={(e) => set('body', e.target.value)} placeholder="Escreva aqui, ou crie o conteúdo a partir de uma resposta das IAs." />
              : <div className="prose" dangerouslySetInnerHTML={{ __html: preview || '<p class="muted">Sem texto.</p>' }} />}
          </div>

          {exportable && (
            <div className="card">
              <h2>Entregar o conteúdo aprovado</h2>
              <p className="small text-2">Versão {item.version}, aprovada por {item.approved_by_name ?? '—'} em {fmtDateTime(item.approved_at)}. O arquivo Markdown leva título, descrição, palavra-chave e endereço no cabeçalho.</p>
              <div className="row">
                <button onClick={() => downloadText(`${item.slug || 'conteudo'}.md`, toMarkdownFile(item))}>Baixar .md</button>
                <button onClick={async () => { await navigator.clipboard.writeText(toMarkdownFile(item)); setMsg({ type: 'success', text: 'Markdown copiado.' }); }}>Copiar Markdown</button>
                <button onClick={async () => { await navigator.clipboard.writeText(renderMarkdown(item.body)); setMsg({ type: 'success', text: 'HTML copiado.' }); }}>Copiar HTML</button>
              </div>
            </div>
          )}
        </div>

        <div className="stack">
          {(item.verification_notes || markers.total > 0) && (
            <div className="verify-box">
              <h2 style={{ marginBottom: 8 }}>Conferir antes de aprovar</h2>
              {markers.total > 0
                ? <p className="small" style={{ marginBottom: 8 }}>Marcações no texto: <strong>{markers.text}</strong>. Confira cada uma, corrija o texto e apague a marcação.</p>
                : <p className="small" style={{ marginBottom: 8, color: 'var(--good)' }}>✓ Nenhuma marcação pendente no texto.</p>}
              {item.verification_notes && (
                <>
                  <div className="small text-2" style={{ marginBottom: 6 }}>Lista feita pela IA na versão final (uso interno, não sai na exportação):</div>
                  <div className="output small">{item.verification_notes}</div>
                </>
              )}
            </div>
          )}
          <div className="card">
            <h2>SEO</h2>
            <div className="field">
              <label>Título para o Google {counter(form.seo_title.length, 30, 60)}</label>
              <input value={form.seo_title} disabled={readOnly} onChange={(e) => set('seo_title', e.target.value)} />
            </div>
            <div className="field">
              <label>Meta descrição {counter(form.seo_description.length, 120, 160)}</label>
              <textarea style={{ minHeight: 80 }} value={form.seo_description} disabled={readOnly} onChange={(e) => set('seo_description', e.target.value)} />
            </div>
            <div className="field"><label>Palavra-chave principal</label><input value={form.focus_keyword} disabled={readOnly} onChange={(e) => set('focus_keyword', e.target.value)} /></div>
            <div className="field"><label>Endereço (slug)</label><input className="mono" value={form.slug} disabled={readOnly} onChange={(e) => set('slug', e.target.value)} /></div>
            <div className="field"><label>Resumo</label><textarea style={{ minHeight: 60 }} value={form.excerpt} disabled={readOnly} onChange={(e) => set('excerpt', e.target.value)} /></div>

            {!readOnly && providers.length > 0 && (
              <div className="row">
                <select style={{ width: 'auto', flex: 1 }} value={seoProvider} onChange={(e) => setSeoProvider(e.target.value)}>
                  {providers.map((p) => <option key={p.id} value={p.id}>{p.label}</option>)}
                </select>
                <button onClick={suggestSeo} disabled={busy || !form.body.trim()}>{busy && !dirty ? 'Pedindo…' : 'Sugerir com IA'}</button>
              </div>
            )}
            {suggestion && (
              <div className="dialog-box">
                <h3>Sugestão da IA</h3>
                <dl className="small">
                  <dt>Título</dt><dd>{suggestion.seo_title}</dd>
                  <dt>Descrição</dt><dd>{suggestion.seo_description}</dd>
                  <dt>Palavra-chave</dt><dd>{suggestion.focus_keyword}</dd>
                  <dt>Slug</dt><dd className="mono">{suggestion.slug}</dd>
                  {suggestion.excerpt && <><dt>Resumo</dt><dd>{suggestion.excerpt}</dd></>}
                </dl>
                <div className="row">
                  <button className="primary" onClick={() => {
                    setForm({ ...form, ...Object.fromEntries(Object.entries(suggestion).filter(([, v]) => v)) });
                    setSuggestion(null);
                    setMsg({ type: 'info', text: 'Sugestão aplicada nos campos. Revise e clique em Salvar.' });
                  }}>Usar sugestão</button>
                  <button onClick={() => setSuggestion(null)}>Descartar</button>
                </div>
              </div>
            )}
          </div>

          <div className="card">
            <h2>Verificação de SEO</h2>
            <ul className="checklist">
              {checks.map((c) => (
                <li key={c.label} className={c.ok === true ? 'ok' : c.ok === 'warn' ? 'warn' : 'bad'}>
                  <span className="mark">{c.ok === true ? '✓' : c.ok === 'warn' ? '!' : '✕'}</span>
                  <span>{c.label}{c.detail && <span className="muted"> · {c.detail}</span>}</span>
                </li>
              ))}
            </ul>
            <p className="small muted" style={{ marginBottom: 0 }}>Verificação automática de forma. Não substitui a revisão do conteúdo.</p>
          </div>

          <div className="card">
            <h2>Histórico</h2>
            {data.reviews.length === 0 && <p className="small muted">Nenhuma decisão ainda.</p>}
            <ul className="timeline">
              {data.reviews.map((r, i) => (
                <li key={i}>
                  <div><strong>{REVIEW_LABEL[r.action] ?? r.action}</strong> <span className="small text-2">· v{r.version}</span></div>
                  <div className="small text-2">{r.user_name ?? '—'} · {fmtDateTime(r.created_at)}</div>
                  {r.note && <div className="small" style={{ marginTop: 2 }}>“{r.note}”</div>}
                </li>
              ))}
            </ul>
            <details>
              <summary className="small text-2">{data.revisions.length === 1 ? '1 versão salva' : `${data.revisions.length} versões salvas`}</summary>
              <ul className="timeline" style={{ marginTop: 8 }}>
                {data.revisions.map((v) => (
                  <li key={v.version}>
                    <button className="link small" onClick={() => viewRevision(v.version)}>Versão {v.version}</button>
                    <span className="small text-2"> · {v.edited_by_name ?? '—'} · {fmtDateTime(v.created_at)}</span>
                  </li>
                ))}
              </ul>
            </details>
            {revisionView && (
              <div className="dialog-box">
                <div className="row"><h3 style={{ margin: 0 }}>Texto da versão {revisionView.version}</h3><span className="spacer" /><button className="small" onClick={() => setRevisionView(null)}>Fechar</button></div>
                <div className="output" style={{ marginTop: 8, maxHeight: 300 }}>{revisionView.body || '(vazio)'}</div>
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
