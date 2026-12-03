import { useCallback, useEffect, useMemo, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { api, ApiError, type ProviderInfo } from '../lib/api';
import { useAuth } from '../lib/auth';
import { fmtDateTime, fmtNumber } from '../lib/format';

type Stage = 'novo' | 'contato' | 'proposta' | 'matriculado' | 'perdido';
interface Lead {
  id: string; name: string; phone: string | null; email: string | null; catalog_item_id: string | null; catalog_title: string | null;
  catalog_kind: 'course' | 'ebook' | null; interest: string; stage: Stage; lost_reason: string; source: string;
  utm_source: string; utm_medium: string; utm_campaign: string; notes: string; owner_id: string | null; owner_name: string | null;
  next_action: string; next_action_at: string | null; last_contact_at: string | null; consent_marketing: boolean; consent_at: string | null;
  consent_source: string; do_not_contact: boolean; hotmart_transaction: string | null; anonymized_at: string | null; version: number;
  created_at: string; updated_at: string;
}
interface LeadEvent { id: string; kind: string; from_stage: Stage | null; to_stage: Stage | null; text: string; created_by_name: string | null; created_at: string }
interface CatalogOption { id: string; title: string; kind: 'course' | 'ebook' }
interface Metrics {
  byStage: Record<Stage, number>; total: number; conversionRate: number | null; overdueActions: number;
  byItem: { catalog_item_id: string | null; title: string; free_text: boolean; total: number; won: number; lost: number; conversionRate: number | null }[];
  bySource: { source: string; total: number; won: number; lost: number; conversionRate: number | null }[];
}

export const STAGES: { id: Stage; label: string; cls: string }[] = [
  { id: 'novo', label: 'Novo', cls: 'neutral' }, { id: 'contato', label: 'Em contato', cls: 'neutral' },
  { id: 'proposta', label: 'Proposta enviada', cls: 'warn' }, { id: 'matriculado', label: 'Matriculado', cls: 'good' },
  { id: 'perdido', label: 'Não seguiu', cls: 'bad' },
];
const stageLabel = (s: Stage) => STAGES.find((x) => x.id === s)!.label;
export const SOURCES: Record<string, string> = {
  manual: 'Cadastro manual', whatsapp: 'WhatsApp', site: 'Site', instagram: 'Instagram', indicacao: 'Indicação', evento: 'Evento/congresso', hotmart: 'Hotmart', outro: 'Outro',
};
const EVENT: Record<string, string> = {
  created: 'Cadastro', stage: 'Mudança de estágio', note: 'Anotação', contact: 'Contato feito', consent: 'Autorização',
  sale_linked: 'Venda ligada', anonymized: 'Dados anonimizados', whatsapp_in: 'WhatsApp recebido', whatsapp_out: 'WhatsApp enviado',
};
const fmtPhone = (p: string | null) => {
  if (!p) return '';
  const m = /^\+55(\d{2})(\d{4,5})(\d{4})$/.exec(p);
  return m ? `(${m[1]}) ${m[2]}-${m[3]}` : p;
};
const fmtDay = (s: string | null) => { if (!s) return ''; const [y, m, d] = s.slice(0, 10).split('-'); return `${d}/${m}/${y}`; };
const iso = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;

function useCatalog() {
  const [items, setItems] = useState<CatalogOption[]>([]);
  useEffect(() => { api<{ items: CatalogOption[] }>('/catalog').then((r) => setItems(r.items)).catch(() => {}); }, []);
  return items;
}

function NewLeadForm({ catalog, onCreated, onCancel }: { catalog: CatalogOption[]; onCreated: (id: string) => void; onCancel: () => void }) {
  const [f, setF] = useState({ name: '', phone: '', email: '', catalog_item_id: '', interest: '', source: 'manual', notes: '', consent_marketing: false, consent_source: '', next_action: '', next_action_at: '' });
  const [error, setError] = useState<string | null>(null);
  const [existing, setExisting] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const save = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true); setError(null); setExisting(null);
    try {
      const r = await api<{ lead: Lead }>('/leads', { method: 'POST', body: { ...f, catalog_item_id: f.catalog_item_id || null, next_action_at: f.next_action_at || null } });
      onCreated(r.lead.id);
    } catch (err) {
      setError((err as Error).message);
      if (err instanceof ApiError && err.status === 409) {
        try { const r = await api<{ leads: Lead[] }>(`/leads?search=${encodeURIComponent(f.phone || f.email)}`); setExisting(r.leads[0]?.id ?? null); } catch { /* sem link */ }
      }
    } finally { setBusy(false); }
  };
  const field = (k: keyof typeof f) => ({ value: f[k] as string, onChange: (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement>) => setF({ ...f, [k]: e.target.value }) });
  return (
    <form className="card stack" onSubmit={save}>
      <h2 style={{ margin: 0 }}>Novo interessado</h2>
      {error && <div className="alert error">{error} {existing && <Link to={`/funil/${existing}`}>Abrir o cadastro existente</Link>}</div>}
      <div className="grid grid-3">
        <label>Nome *<input required minLength={2} {...field('name')} /></label>
        <label>Telefone / WhatsApp<input inputMode="tel" placeholder="(48) 99999-0000" {...field('phone')} /></label>
        <label>E-mail<input type="email" {...field('email')} /></label>
        <label>Curso ou livro de interesse
          <select {...field('catalog_item_id')}>
            <option value="">— ainda não definido —</option>
            {catalog.map((c) => <option key={c.id} value={c.id}>{c.kind === 'course' ? 'Curso' : 'eBook'}: {c.title}</option>)}
          </select>
        </label>
        {!f.catalog_item_id && <label>Interesse (texto livre)<input placeholder="ex.: pós em neurologia" {...field('interest')} /></label>}
        <label>Como chegou
          <select {...field('source')}>{Object.entries(SOURCES).filter(([k]) => k !== 'hotmart').map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select>
        </label>
        <label>Próxima ação<input placeholder="ex.: enviar programa" {...field('next_action')} /></label>
        <label>Para quando<input type="date" {...field('next_action_at')} /></label>
      </div>
      <label>Anotações<textarea rows={2} {...field('notes')} /></label>
      <div className="consent-box">
        <label className="row" style={{ margin: 0 }}>
          <input type="checkbox" style={{ width: 'auto' }} checked={f.consent_marketing} onChange={(e) => setF({ ...f, consent_marketing: e.target.checked })} />
          A pessoa autorizou receber divulgação de cursos e livros
        </label>
        {f.consent_marketing && <label className="small">Como autorizou? *<input required placeholder='ex.: "pediu para receber novidades pelo WhatsApp em 17/11"' {...field('consent_source')} /></label>}
        <p className="small text-2" style={{ margin: 0 }}>Responder a quem pediu informação não depende desta autorização. Para enviar divulgação depois, sim (LGPD).</p>
      </div>
      <div className="row">
        <button type="submit" className="primary" disabled={busy}>{busy ? 'Salvando…' : 'Cadastrar'}</button>
        <button type="button" onClick={onCancel}>Cancelar</button>
      </div>
    </form>
  );
}

export function FunnelPage() {
  const { can } = useAuth();
  const navigate = useNavigate();
  const catalog = useCatalog();
  const [leads, setLeads] = useState<Lead[] | null>(null);
  const [today, setToday] = useState('');
  const [metrics, setMetrics] = useState<Metrics | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [filter, setFilter] = useState({ item: '', search: '' });
  const [creating, setCreating] = useState(false);
  const [showClosed, setShowClosed] = useState(false);
  const range = useMemo(() => { const t = new Date(); return { from: iso(new Date(t.getFullYear(), t.getMonth() - 2, 1)), to: iso(t) }; }, []);

  const load = useCallback(async () => {
    const q = new URLSearchParams();
    if (filter.item) q.set('item', filter.item);
    if (filter.search.trim()) q.set('search', filter.search.trim());
    try {
      const [l, m] = await Promise.all([api<{ leads: Lead[]; today: string }>(`/leads?${q}`), api<Metrics>(`/leads/metrics?from=${range.from}&to=${range.to}`)]);
      setLeads(l.leads); setToday(l.today); setMetrics(m); setError(null);
    } catch (e) { setError((e as Error).message); }
  }, [filter, range]);
  useEffect(() => { const t = setTimeout(load, filter.search ? 300 : 0); return () => clearTimeout(t); }, [load, filter.search]);

  const columns = STAGES.filter((s) => showClosed || (s.id !== 'matriculado' && s.id !== 'perdido'));
  const overdue = (l: Lead) => !!l.next_action_at && l.next_action_at < today && ['novo', 'contato', 'proposta'].includes(l.stage);

  return (
    <div className="stack">
      <div className="page-head">
        <div>
          <h1>Funil de matrículas</h1>
          <p>Interessados em cursos, pós-graduações, imersões e livros, do primeiro contato à matrícula. Aqui ficam dados pessoais: use só para atender quem procurou o InstitutoVet.</p>
        </div>
        {can('leads.edit') && !creating && <button className="primary" type="button" onClick={() => setCreating(true)}>+ Novo interessado</button>}
      </div>
      {error && <div className="alert error">{error}</div>}
      {creating && <NewLeadForm catalog={catalog} onCancel={() => setCreating(false)} onCreated={(id) => navigate(`/funil/${id}`)} />}

      {metrics && (
        <div className="grid grid-4">
          <div className="card"><div className="stat-label">Em andamento</div><div className="stat-value">{fmtNumber((metrics.byStage.novo ?? 0) + (metrics.byStage.contato ?? 0) + (metrics.byStage.proposta ?? 0))}</div><span className="stat-sub">cadastrados nos últimos 3 meses</span></div>
          <div className="card"><div className="stat-label">Matriculados</div><div className="stat-value">{fmtNumber(metrics.byStage.matriculado ?? 0)}</div><span className="stat-sub">mesmo período</span></div>
          <div className="card"><div className="stat-label">Taxa de conversão</div><div className="stat-value">{metrics.conversionRate === null ? '—' : `${fmtNumber(metrics.conversionRate)}%`}</div><span className="stat-sub">matriculados ÷ (matriculados + não seguiram)</span></div>
          <div className="card"><div className="stat-label">Ações atrasadas</div><div className="stat-value" style={{ color: metrics.overdueActions ? 'var(--critical)' : undefined }}>{fmtNumber(metrics.overdueActions)}</div><span className="stat-sub">próxima ação com data vencida</span></div>
        </div>
      )}

      <div className="card">
        <div className="row">
          <input type="search" placeholder="Buscar por nome, telefone, e-mail ou interesse" value={filter.search} onChange={(e) => setFilter({ ...filter, search: e.target.value })} style={{ maxWidth: 340 }} aria-label="Buscar" />
          <select value={filter.item} onChange={(e) => setFilter({ ...filter, item: e.target.value })} style={{ width: 'auto' }} aria-label="Curso">
            <option value="">Todos os cursos e livros</option>
            {catalog.map((c) => <option key={c.id} value={c.id}>{c.title}</option>)}
          </select>
          <span className="spacer" />
          <label className="row small" style={{ margin: 0 }}><input type="checkbox" style={{ width: 'auto' }} checked={showClosed} onChange={(e) => setShowClosed(e.target.checked)} /> Mostrar matriculados e quem não seguiu</label>
        </div>
      </div>

      {!leads && <p className="muted">Carregando…</p>}
      {leads && leads.length === 0 && !filter.search && !filter.item && (
        <div className="alert info">Nenhum interessado ainda. Cadastre quem pediu informação por WhatsApp, Instagram, telefone ou em eventos. Quando o WhatsApp estiver ligado ao sistema, as conversas novas entram aqui sozinhas.</div>
      )}
      {leads && (leads.length > 0 || filter.search || filter.item) && (
        <div className="kanban" style={{ gridTemplateColumns: `repeat(${columns.length}, minmax(220px, 1fr))` }}>
          {columns.map((col) => {
            const list = leads.filter((l) => l.stage === col.id);
            return (
              <div key={col.id} className="kanban-col">
                <div className="kanban-head"><span className={`badge ${col.cls}`}>{col.label}</span><span className="small text-2">{list.length}</span></div>
                {list.length === 0 && <p className="small muted" style={{ margin: '6px 4px' }}>—</p>}
                {list.map((l) => (
                  <Link key={l.id} to={`/funil/${l.id}`} className="kanban-card">
                    <strong>{l.name}</strong>
                    <span className="small text-2">{l.catalog_title ?? (l.interest || 'interesse não definido')}</span>
                    {l.next_action && <span className="small" style={{ color: overdue(l) ? 'var(--critical)' : undefined }}>{overdue(l) ? '⚠ ' : '→ '}{l.next_action}{l.next_action_at ? ` · ${fmtDay(l.next_action_at)}` : ''}</span>}
                    <span className="small text-2">{SOURCES[l.source] ?? l.source}{l.owner_name ? ` · ${l.owner_name}` : ''}</span>
                  </Link>
                ))}
              </div>
            );
          })}
        </div>
      )}

      {metrics && metrics.total > 0 && (
        <div className="grid grid-2">
          <div className="card table-wrap">
            <h2>Por curso ou livro (últimos 3 meses)</h2>
            <table>
              <thead><tr><th>Curso/livro</th><th className="num">Interessados</th><th className="num">Matriculados</th><th className="num">Conversão</th></tr></thead>
              <tbody>{metrics.byItem.map((r) => <tr key={(r.catalog_item_id ?? '') + r.title}><td className="small">{r.title}{r.free_text && <span className="text-2"> (texto livre)</span>}</td><td className="num">{r.total}</td><td className="num">{r.won}</td><td className="num">{r.conversionRate === null ? '—' : `${fmtNumber(r.conversionRate)}%`}</td></tr>)}</tbody>
            </table>
          </div>
          <div className="card table-wrap">
            <h2>Por origem (últimos 3 meses)</h2>
            <table>
              <thead><tr><th>Origem</th><th className="num">Interessados</th><th className="num">Matriculados</th><th className="num">Conversão</th></tr></thead>
              <tbody>{metrics.bySource.map((r) => <tr key={r.source}><td className="small">{SOURCES[r.source] ?? r.source}</td><td className="num">{r.total}</td><td className="num">{r.won}</td><td className="num">{r.conversionRate === null ? '—' : `${fmtNumber(r.conversionRate)}%`}</td></tr>)}</tbody>
            </table>
          </div>
        </div>
      )}
    </div>
  );
}

export function LeadPage() {
  const { id } = useParams();
  const { can } = useAuth();
  const catalog = useCatalog();
  const [lead, setLead] = useState<Lead | null>(null);
  const [events, setEvents] = useState<LeadEvent[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [msg, setMsg] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [edit, setEdit] = useState<Partial<Lead> | null>(null);
  const [log, setLog] = useState({ kind: 'contact' as 'contact' | 'note', text: '' });
  const [providers, setProviders] = useState<ProviderInfo[]>([]);
  const [provider, setProvider] = useState('');
  const [goal, setGoal] = useState('');
  const [suggestion, setSuggestion] = useState<{ text: string; pending: number } | null>(null);
  const [sale, setSale] = useState('');

  const load = useCallback(async () => {
    try { const r = await api<{ lead: Lead; events: LeadEvent[] }>(`/leads/${id}`); setLead(r.lead); setEvents(r.events); setError(null); }
    catch (e) { setError((e as Error).message); }
  }, [id]);
  useEffect(() => { load(); }, [load]);
  useEffect(() => {
    if (!can('ai.use')) return;
    api<{ providers: ProviderInfo[] }>('/ai/providers').then((r) => {
      setProviders(r.providers);
      const conf = r.providers.filter((p) => p.configured);
      setProvider(conf.find((p) => p.id === 'anthropic')?.id ?? conf[0]?.id ?? '');
    }).catch(() => {});
  }, [can]);

  const run = async (fn: () => Promise<string | void>) => {
    setBusy(true); setError(null); setMsg(null);
    try { const m = await fn(); if (m) setMsg(m); await load(); }
    catch (e) { setError((e as Error).message); }
    finally { setBusy(false); }
  };

  if (!lead) return error ? <div className="alert error">{error}</div> : <p className="muted">Carregando…</p>;
  const editable = can('leads.edit') && !lead.anonymized_at;
  const isOpen = ['novo', 'contato', 'proposta'].includes(lead.stage);

  const changeStage = (stage: Stage) => run(async () => {
    let lostReason = '';
    if (stage === 'perdido') {
      lostReason = window.prompt('Por que a pessoa não seguiu? (ex.: preço, data, escolheu outro curso)') ?? '';
      if (!lostReason.trim()) return;
    }
    await api(`/leads/${lead.id}/stage`, { method: 'POST', body: { stage, lostReason } });
  });
  const saveEdit = () => run(async () => {
    await api(`/leads/${lead.id}`, { method: 'PATCH', body: { ...edit, version: lead.version } });
    setEdit(null);
    return 'Cadastro atualizado.';
  });
  const addLog = () => run(async () => {
    await api(`/leads/${lead.id}/events`, { method: 'POST', body: log });
    setLog({ ...log, text: '' });
  });
  const suggest = () => run(async () => {
    const r = await api<{ text: string; pending: number }>(`/leads/${lead.id}/suggest`, { method: 'POST', body: { provider, goal } });
    setSuggestion(r);
  });
  const linkSale = () => run(async () => {
    await api(`/leads/${lead.id}/sale`, { method: 'POST', body: { transaction: sale } });
    setSale('');
    return 'Venda ligada: interessado marcado como matriculado.';
  });
  const anonymize = () => run(async () => {
    const reason = window.prompt('Anonimizar apaga nome, telefone, e-mail e anotações desta pessoa, e não pode ser desfeito. Motivo (ex.: pedido do titular em 17/11):') ?? '';
    if (reason.trim().length < 5) return;
    await api(`/leads/${lead.id}/anonymize`, { method: 'POST', body: { reason } });
    return 'Dados pessoais apagados. O registro estatístico (estágio, curso, origem) foi mantido.';
  });
  const copy = async (text: string) => { try { await navigator.clipboard.writeText(text); setMsg('Mensagem copiada.'); } catch { setMsg('Não foi possível copiar: selecione o texto e copie.'); } };
  const waLink = lead.phone && suggestion ? `https://wa.me/${lead.phone.replace('+', '')}?text=${encodeURIComponent(suggestion.text)}` : null;

  return (
    <div className="stack">
      <div className="page-head">
        <div>
          <p className="small" style={{ margin: 0 }}><Link to="/funil">← Funil de matrículas</Link></p>
          <h1>{lead.name}</h1>
          <div className="row small text-2">
            <span className={`badge ${STAGES.find((s) => s.id === lead.stage)!.cls}`}>{stageLabel(lead.stage)}</span>
            {lead.phone && <span>{fmtPhone(lead.phone)}</span>}
            {lead.email && <span>{lead.email}</span>}
            <span>{SOURCES[lead.source] ?? lead.source}</span>
            {lead.owner_name && <span>Responsável: {lead.owner_name}</span>}
          </div>
        </div>
        {editable && (
          <div className="row">
            {STAGES.filter((s) => s.id !== lead.stage).map((s) => <button key={s.id} type="button" onClick={() => changeStage(s.id)} disabled={busy}>{s.label}</button>)}
          </div>
        )}
      </div>
      {error && <div className="alert error">{error}</div>}
      {msg && <div className="alert success small">{msg}</div>}
      {lead.anonymized_at && <div className="alert info">Dados pessoais anonimizados em {fmtDateTime(lead.anonymized_at)}. Ficou só o registro estatístico.</div>}
      {lead.do_not_contact && !lead.anonymized_at && <div className="alert error">Esta pessoa pediu para não ser mais contatada.</div>}
      {lead.stage === 'perdido' && lead.lost_reason && <div className="alert info small">Motivo de não seguir: {lead.lost_reason}</div>}

      <div className="grid grid-2">
        <div className="card stack">
          <div className="row"><h2 style={{ margin: 0 }}>Cadastro</h2><span className="spacer" />{editable && !edit && <button type="button" onClick={() => setEdit({})}>Editar</button>}</div>
          {!edit ? (
            <dl className="facts">
              <dt>Interesse</dt><dd>{lead.catalog_title ? <Link to={`/catalogo/${lead.catalog_item_id}`}>{lead.catalog_title}</Link> : lead.interest || '—'}</dd>
              <dt>Próxima ação</dt><dd>{lead.next_action ? `${lead.next_action}${lead.next_action_at ? ` · ${fmtDay(lead.next_action_at)}` : ''}` : '—'}</dd>
              <dt>Último contato</dt><dd>{lead.last_contact_at ? fmtDateTime(lead.last_contact_at) : '—'}</dd>
              <dt>Divulgação</dt><dd>{lead.consent_marketing ? `Autorizada (${lead.consent_source})` : 'Não autorizada'}</dd>
              {(lead.utm_source || lead.utm_campaign) && <><dt>Campanha</dt><dd>{[lead.utm_source, lead.utm_medium, lead.utm_campaign].filter(Boolean).join(' / ')}</dd></>}
              {lead.hotmart_transaction && <><dt>Venda Hotmart</dt><dd>{lead.hotmart_transaction}</dd></>}
              <dt>Anotações</dt><dd style={{ whiteSpace: 'pre-wrap' }}>{lead.notes || '—'}</dd>
              <dt>Cadastrado em</dt><dd>{fmtDateTime(lead.created_at)}</dd>
            </dl>
          ) : (
            <div className="stack">
              {(['name', 'phone', 'email'] as const).map((k) => (
                <label key={k}>{{ name: 'Nome', phone: 'Telefone', email: 'E-mail' }[k]}<input defaultValue={lead[k] ? (k === 'phone' ? fmtPhone(lead[k]) : lead[k]!) : ''} onChange={(e) => setEdit({ ...edit, [k]: e.target.value })} /></label>
              ))}
              <label>Curso ou livro de interesse
                <select defaultValue={lead.catalog_item_id ?? ''} onChange={(e) => setEdit({ ...edit, catalog_item_id: e.target.value || null })}>
                  <option value="">— ainda não definido —</option>
                  {catalog.map((c) => <option key={c.id} value={c.id}>{c.kind === 'course' ? 'Curso' : 'eBook'}: {c.title}</option>)}
                </select>
              </label>
              <label>Interesse (texto livre)<input defaultValue={lead.interest} onChange={(e) => setEdit({ ...edit, interest: e.target.value })} /></label>
              <div className="grid grid-2" style={{ gap: 8 }}>
                <label>Próxima ação<input defaultValue={lead.next_action} onChange={(e) => setEdit({ ...edit, next_action: e.target.value })} /></label>
                <label>Para quando<input type="date" defaultValue={lead.next_action_at ?? ''} onChange={(e) => setEdit({ ...edit, next_action_at: e.target.value || null })} /></label>
              </div>
              <label>Anotações<textarea rows={3} defaultValue={lead.notes} onChange={(e) => setEdit({ ...edit, notes: e.target.value })} /></label>
              <label className="row" style={{ margin: 0 }}><input type="checkbox" style={{ width: 'auto' }} defaultChecked={lead.consent_marketing} onChange={(e) => setEdit({ ...edit, consent_marketing: e.target.checked })} /> Autorizou receber divulgação</label>
              {(edit.consent_marketing ?? lead.consent_marketing) && <label className="small">Como autorizou?<input defaultValue={lead.consent_source} onChange={(e) => setEdit({ ...edit, consent_source: e.target.value })} /></label>}
              <div className="row"><button className="primary" type="button" onClick={saveEdit} disabled={busy}>Salvar</button><button type="button" onClick={() => setEdit(null)}>Cancelar</button></div>
            </div>
          )}
        </div>

        <div className="stack">
          {can('ai.use') && !lead.anonymized_at && !lead.do_not_contact && (
            <div className="card stack">
              <h2 style={{ margin: 0 }}>Mensagem sugerida pela IA</h2>
              <p className="small text-2" style={{ margin: 0 }}>A IA usa só a ficha do curso (Cursos e eBooks) e o histórico abaixo. Recebe só o primeiro nome, sem telefone nem e-mail. Nada é enviado sozinho: você revisa e envia.</p>
              <input placeholder="O que a mensagem deve fazer? (opcional) ex.: responder sobre a carga horária" value={goal} onChange={(e) => setGoal(e.target.value)} />
              <div className="row">
                <select value={provider} onChange={(e) => setProvider(e.target.value)} style={{ width: 'auto' }} aria-label="IA">
                  {providers.map((p) => <option key={p.id} value={p.id} disabled={!p.configured}>{p.label}{p.configured ? '' : ' (sem chave)'}</option>)}
                </select>
                <button type="button" className="primary" onClick={suggest} disabled={busy || !provider}>{busy ? 'Escrevendo…' : 'Sugerir mensagem'}</button>
              </div>
              {!lead.catalog_item_id && <p className="small" style={{ margin: 0 }}>Sem curso ligado, a IA não tem detalhes para citar. Ligue o interesse a um item de Cursos e eBooks.</p>}
              {suggestion && (
                <div className="stack">
                  <textarea rows={6} value={suggestion.text} onChange={(e) => setSuggestion({ ...suggestion, text: e.target.value })} />
                  {suggestion.pending > 0 && <div className="alert error small">A mensagem tem {suggestion.pending} informação(ões) faltando, marcadas com [INFORMAÇÃO NECESSÁRIA]. Complete antes de enviar.</div>}
                  <div className="row">
                    <button type="button" onClick={() => copy(suggestion.text)}>Copiar</button>
                    {waLink && suggestion.pending === 0 && <a className="btn" href={waLink} target="_blank" rel="noopener noreferrer">Abrir no WhatsApp</a>}
                    {editable && <button type="button" onClick={() => setLog({ kind: 'contact', text: `Mensagem enviada: ${suggestion.text}` })}>Registrar como enviada</button>}
                  </div>
                </div>
              )}
            </div>
          )}

          {editable && (
            <div className="card stack">
              <h2 style={{ margin: 0 }}>Registrar</h2>
              <div className="row">
                <select value={log.kind} onChange={(e) => setLog({ ...log, kind: e.target.value as 'contact' | 'note' })} style={{ width: 'auto' }} aria-label="Tipo de registro">
                  <option value="contact">Contato feito (mensagem, ligação, e-mail)</option>
                  <option value="note">Anotação interna</option>
                </select>
              </div>
              <textarea rows={3} value={log.text} onChange={(e) => setLog({ ...log, text: e.target.value })} placeholder="O que foi conversado?" />
              <div className="row"><button type="button" className="primary" onClick={addLog} disabled={busy || !log.text.trim()}>Registrar</button></div>
            </div>
          )}

          {editable && isOpen && (
            <div className="card stack">
              <h2 style={{ margin: 0 }}>Matrícula feita pela Hotmart?</h2>
              <p className="small text-2" style={{ margin: 0 }}>Informe o código da transação (aparece no e-mail de venda da Hotmart). A venda precisa já estar importada em Inteligência comercial.</p>
              <div className="row"><input placeholder="ex.: HP1234567890" value={sale} onChange={(e) => setSale(e.target.value)} style={{ maxWidth: 260 }} /><button type="button" onClick={linkSale} disabled={busy || sale.trim().length < 3}>Ligar venda</button></div>
            </div>
          )}
        </div>
      </div>

      <div className="card">
        <h2>Histórico</h2>
        {events.length === 0 && <p className="muted small">Sem registros.</p>}
        <ul className="timeline">
          {events.map((e) => (
            <li key={e.id}>
              <div className="small text-2">{fmtDateTime(e.created_at)}{e.created_by_name ? ` · ${e.created_by_name}` : ''}</div>
              <div><strong>{EVENT[e.kind] ?? e.kind}</strong>{e.from_stage && e.to_stage ? `: ${stageLabel(e.from_stage)} → ${stageLabel(e.to_stage)}` : ''}</div>
              {e.text && <div className="small" style={{ whiteSpace: 'pre-wrap' }}>{e.text}</div>}
            </li>
          ))}
        </ul>
      </div>

      {can('leads.privacy') && !lead.anonymized_at && (
        <details className="card">
          <summary><strong>Dados pessoais (LGPD)</strong></summary>
          <p className="small text-2">Se a pessoa pedir uma cópia dos dados ou a exclusão, use os botões abaixo. As duas ações ficam registradas na Auditoria.</p>
          <div className="row">
            <a className="btn" href={`/api/leads/${lead.id}/export`}>Baixar os dados desta pessoa (.json)</a>
            <button type="button" className="danger" onClick={anonymize} disabled={busy}>Anonimizar</button>
          </div>
        </details>
      )}
    </div>
  );
}
