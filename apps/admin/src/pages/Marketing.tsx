import { useCallback, useEffect, useMemo, useState, type FormEvent } from 'react';
import { Link } from 'react-router-dom';
import { api, type ProviderInfo } from '../lib/api';
import { useAuth } from '../lib/auth';
import { STATUS_INFO, type ContentStatus } from '../lib/content';

type Channel = 'instagram' | 'facebook' | 'linkedin' | 'youtube' | 'tiktok' | 'whatsapp' | 'email' | 'blog' | 'outro';
type PostStatus = 'idea' | 'in_production' | 'ready' | 'published' | 'cancelled';

interface Post {
  id: string; channel: Channel; planned_date: string; topic: string; objective: string; format: string; angle: string;
  status: PostStatus; notes: string; catalog_item_id: string | null; trend_request_id: string | null; trend_index: number | null;
  article_id: string | null; content_item_id: string | null; published_url: string | null; version: number;
  catalog_title: string | null; article_title: string | null; trend_title: string | null;
  content_status: ContentStatus | null; content_title: string | null;
  image_path: string | null; image_approved_at: string | null; carousel_approved_at: string | null; video_path: string | null; video_approved_at: string | null;
  media_url: string | null; buffer_channel_name: string | null; buffer_service: string | null; buffer_post_id: string | null;
  buffer_status: string | null; buffer_due_at: string | null; buffer_error: string | null; buffer_sent_at: string | null; buffer_synced_at: string | null;
}
interface BufferChannel { id: string; name: string; service: string; usable: boolean; isDisconnected: boolean; isLocked: boolean }
const BUFFER_STATUS: Record<string, { label: string; cls: string }> = {
  scheduled: { label: 'Agendado no Buffer', cls: 'good' }, sending: { label: 'Publicando…', cls: 'warn' }, sent: { label: 'Publicado pelo Buffer', cls: 'good' },
  error: { label: 'Erro no Buffer', cls: 'bad' }, draft: { label: 'Rascunho no Buffer', cls: 'neutral' }, needs_approval: { label: 'Aguardando aprovação no Buffer', cls: 'warn' },
  removed: { label: 'Removido do Buffer', cls: 'neutral' },
};
const SERVICE_LABEL: Record<string, string> = { instagram: 'Instagram', facebook: 'Facebook', linkedin: 'LinkedIn', tiktok: 'TikTok', youtube: 'YouTube', threads: 'Threads', twitter: 'X' };
const fmtWhen = (iso: string | null) => (iso ? new Date(iso).toLocaleString('pt-BR', { dateStyle: 'short', timeStyle: 'short' }) : '');
interface Options {
  channels: { id: Channel; label: string }[];
  material: {
    catalog: { id: string; kind: string; title: string; status: string; start_date: string | null }[];
    trends: { requestId: string; index: number; title: string; evidence: string; report: string }[];
    articles: { id: string; title: string }[];
  };
}

const STATUS: Record<PostStatus, { label: string; cls: string }> = {
  idea: { label: 'Ideia', cls: 'neutral' },
  in_production: { label: 'Em produção', cls: 'warn' },
  ready: { label: 'Pronto', cls: 'good' },
  published: { label: '● Publicado', cls: 'good' },
  cancelled: { label: 'Cancelado', cls: 'bad' },
};
const SHORT: Record<Channel, string> = {
  instagram: 'IG', facebook: 'FB', linkedin: 'IN', youtube: 'YT', tiktok: 'TT', whatsapp: 'WA', email: 'E-mail', blog: 'Blog', outro: 'Outro',
};
const WEEKDAYS = ['Seg', 'Ter', 'Qua', 'Qui', 'Sex', 'Sáb', 'Dom'];

const iso = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
const addDays = (d: Date, n: number) => new Date(d.getFullYear(), d.getMonth(), d.getDate() + n);
const fmtDay = (s: string) => { const [y, m, d] = s.split('-'); return `${d}/${m}/${y}`; };

/** Semanas (segunda a domingo) que cobrem o mês. */
function monthGrid(year: number, month: number): Date[][] {
  const first = new Date(year, month, 1);
  const start = addDays(first, -((first.getDay() + 6) % 7));
  const weeks: Date[][] = [];
  for (let d = start; weeks.length < 6; ) {
    const week = Array.from({ length: 7 }, (_, i) => addDays(d, i));
    weeks.push(week);
    d = addDays(d, 7);
    if (d.getMonth() !== month && d > first) break;
  }
  return weeks;
}

export function MarketingPage() {
  const { can } = useAuth();
  const now = new Date();
  const [ym, setYm] = useState({ y: now.getFullYear(), m: now.getMonth() });
  const [posts, setPosts] = useState<Post[]>([]);
  const [opts, setOpts] = useState<Options | null>(null);
  const [channelFilter, setChannelFilter] = useState<'' | Channel>('');
  const [selected, setSelected] = useState<Post | 'new' | null>(null);
  const [newDate, setNewDate] = useState(iso(now));
  const [showPlanner, setShowPlanner] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const editable = can('marketing.edit');

  const weeks = useMemo(() => monthGrid(ym.y, ym.m), [ym]);
  const from = iso(weeks[0]![0]!);
  const to = iso(weeks.at(-1)![6]!);

  const load = useCallback(async () => {
    try {
      const qs = new URLSearchParams({ from, to });
      if (channelFilter) qs.set('channel', channelFilter);
      const r = await api<{ posts: Post[] }>(`/marketing/posts?${qs}`);
      setPosts(r.posts);
      setSelected((cur) => (cur && cur !== 'new' ? r.posts.find((p) => p.id === cur.id) ?? cur : cur));
      setError(null);
    } catch (e) {
      setError((e as Error).message);
    }
  }, [from, to, channelFilter]);

  useEffect(() => { load(); }, [load]);
  useEffect(() => { api<Options>('/marketing/options').then(setOpts).catch(() => {}); }, []);

  const byDay = useMemo(() => {
    const m = new Map<string, Post[]>();
    for (const p of posts) m.set(p.planned_date, [...(m.get(p.planned_date) ?? []), p]);
    return m;
  }, [posts]);

  const monthRaw = new Date(ym.y, ym.m, 1).toLocaleDateString('pt-BR', { month: 'long', year: 'numeric' });
  const monthName = monthRaw.charAt(0).toUpperCase() + monthRaw.slice(1);
  const monthPosts = posts.filter((p) => p.planned_date.slice(0, 7) === `${ym.y}-${String(ym.m + 1).padStart(2, '0')}`);
  const counts = (Object.keys(STATUS) as PostStatus[]).map((s) => [s, monthPosts.filter((p) => p.status === s).length] as const);
  const move = (n: number) => setYm(({ y, m }) => { const d = new Date(y, m + n, 1); return { y: d.getFullYear(), m: d.getMonth() }; });

  return (
    <div className="stack">
      <div className="page-head">
        <div>
          <h1>Marketing e redes sociais</h1>
          <p>Calendário de publicações. As IAs sugerem a programação a partir dos seus cursos, eBooks, tendências e artigos aprovados, e escrevem cada post. Nenhum post fica pronto sem o texto aprovado.</p>
        </div>
        {editable && (
          <div className="row">
            <button type="button" onClick={() => { setNewDate(iso(new Date(ym.y, ym.m, Math.max(1, ym.m === now.getMonth() ? now.getDate() : 1)))); setSelected('new'); }}>+ Novo post</button>
            {can('ai.use') && <button type="button" className="primary" onClick={() => setShowPlanner((v) => !v)}>{showPlanner ? 'Fechar planejamento' : 'Planejar com IA'}</button>}
          </div>
        )}
      </div>
      {error && <div className="alert error">{error}</div>}

      {showPlanner && opts && <Planner opts={opts} onDone={(start) => { const d = new Date(`${start}T12:00:00`); setYm({ y: d.getFullYear(), m: d.getMonth() }); load(); }} />}

      {selected && opts && (
        <PostEditor
          key={selected === 'new' ? `new-${newDate}` : selected.id}
          post={selected === 'new' ? null : selected}
          defaultDate={newDate}
          opts={opts}
          onClose={() => setSelected(null)}
          onSaved={(p) => { setSelected(p); load(); }}
        />
      )}

      <div className="card">
        <div className="row" style={{ marginBottom: 12 }}>
          <button type="button" onClick={() => move(-1)} aria-label="Mês anterior">‹</button>
          <h2 style={{ margin: 0, minWidth: 180, textAlign: 'center' }}>{monthName}</h2>
          <button type="button" onClick={() => move(1)} aria-label="Próximo mês">›</button>
          <button type="button" onClick={() => setYm({ y: now.getFullYear(), m: now.getMonth() })}>Hoje</button>
          <span className="spacer" />
          <select value={channelFilter} onChange={(e) => setChannelFilter(e.target.value as '' | Channel)} style={{ width: 'auto' }} aria-label="Canal">
            <option value="">Todos os canais</option>
            {opts?.channels.map((c) => <option key={c.id} value={c.id}>{c.label}</option>)}
          </select>
        </div>
        <div className="row small text-2" style={{ marginBottom: 10 }}>
          {counts.map(([s, n]) => <span key={s}><span className={`badge ${STATUS[s].cls}`}>{STATUS[s].label}</span> {n}</span>)}
        </div>
        <div className="cal">
          {WEEKDAYS.map((d) => <div key={d} className="cal-head">{d}</div>)}
          {weeks.flat().map((d) => {
            const key = iso(d);
            const list = byDay.get(key) ?? [];
            const out = d.getMonth() !== ym.m;
            return (
              <div key={key} className={`cal-day ${out ? 'out' : ''} ${key === iso(now) ? 'today' : ''}`}
                onDoubleClick={() => { if (editable) { setNewDate(key); setSelected('new'); window.scrollTo({ top: 0, behavior: 'smooth' }); } }}>
                <div className="cal-num">{d.getDate()}</div>
                {list.map((p) => (
                  <button type="button" key={p.id} className={`cal-post st-${p.status} ${selected !== 'new' && selected?.id === p.id ? 'on' : ''}`}
                    title={`${p.topic} — ${STATUS[p.status].label}`} onClick={() => { setSelected(p); window.scrollTo({ top: 0, behavior: 'smooth' }); }}>
                    <strong>{SHORT[p.channel]}</strong> {p.topic}
                  </button>
                ))}
              </div>
            );
          })}
        </div>
        {editable && <p className="small muted" style={{ margin: '8px 0 0' }}>Dica: dois cliques num dia criam um post nessa data.</p>}
      </div>

      <div className="card table-wrap">
        <h2>Posts do mês</h2>
        <table>
          <thead><tr><th>Data</th><th>Canal</th><th>Tema</th><th>Base</th><th>Situação</th><th>Texto</th></tr></thead>
          <tbody>
            {monthPosts.length === 0 && <tr><td colSpan={6} className="empty">Nenhum post neste mês.</td></tr>}
            {monthPosts.map((p) => (
              <tr key={p.id}>
                <td className="small" style={{ whiteSpace: 'nowrap' }}>{fmtDay(p.planned_date)}</td>
                <td className="text-2">{opts?.channels.find((c) => c.id === p.channel)?.label ?? p.channel}</td>
                <td><button type="button" className="link" onClick={() => { setSelected(p); window.scrollTo({ top: 0, behavior: 'smooth' }); }}>{p.topic}</button></td>
                <td className="small text-2">{baseLabel(p) ?? '—'}</td>
                <td><span className={`badge ${STATUS[p.status].cls}`}>{STATUS[p.status].label}</span></td>
                <td>{p.content_item_id && p.content_status ? <Link to={`/conteudos/${p.content_item_id}`}><span className={`badge ${STATUS_INFO[p.content_status].cls}`}>{STATUS_INFO[p.content_status].label}</span></Link> : <span className="muted small">—</span>}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

function baseLabel(p: Post): string | null {
  if (p.catalog_title) return `Curso/eBook: ${p.catalog_title}`;
  if (p.trend_title) return `Tendência: ${p.trend_title}`;
  if (p.article_title) return `Artigo: ${p.article_title}`;
  return null;
}

function Planner({ opts, onDone }: { opts: Options; onDone: (start: string) => void }) {
  const today = new Date();
  const [start, setStart] = useState(iso(addDays(today, 1)));
  const [end, setEnd] = useState(iso(addDays(today, 28)));
  const [perWeek, setPerWeek] = useState<Partial<Record<Channel, number>>>({ instagram: 3, linkedin: 2 });
  const [objectives, setObjectives] = useState('');
  const [providers, setProviders] = useState<ProviderInfo[]>([]);
  const [provider, setProvider] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<{ created: number; warnings: string[] } | null>(null);

  useEffect(() => {
    api<{ providers: ProviderInfo[] }>('/ai/providers').then((r) => {
      setProviders(r.providers);
      const conf = r.providers.filter((p) => p.configured);
      setProvider(conf.find((p) => p.id === 'anthropic')?.id ?? conf[0]?.id ?? '');
    }).catch(() => {});
  }, []);

  const channels = Object.entries(perWeek).filter(([, n]) => n && n > 0).map(([channel, n]) => ({ channel, perWeek: n! }));
  const m = opts.material;

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    setResult(null);
    try {
      const r = await api<{ created: number; warnings: string[] }>('/marketing/plan', { method: 'POST', body: { start, end, channels, objectives, provider } });
      setResult(r);
      onDone(start);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <form className="card" onSubmit={submit}>
      <h2>Planejar com IA</h2>
      <p className="small text-2" style={{ marginTop: 0 }}>
        Material que a IA vai considerar: <strong>{m.catalog.length}</strong> curso(s)/eBook(s), <strong>{m.trends.length}</strong> tendência(s) pesquisada(s) e <strong>{m.articles.length}</strong> artigo(s) aprovado(s).
        Ela sugere só temas, datas e canais; os posts entram como <strong>ideia</strong> para você revisar.
        {m.catalog.length + m.trends.length + m.articles.length === 0 && ' Sem material, as sugestões serão genéricas: cadastre cursos/eBooks ou faça uma pesquisa de tendências antes.'}
      </p>
      <div className="grid grid-3">
        <div className="field"><label htmlFor="pl-s">De</label><input id="pl-s" type="date" value={start} onChange={(e) => setStart(e.target.value)} required /></div>
        <div className="field"><label htmlFor="pl-e">Até (máx. 2 meses)</label><input id="pl-e" type="date" value={end} onChange={(e) => setEnd(e.target.value)} required /></div>
        <div className="field"><label htmlFor="pl-p">IA que planeja</label>
          <select id="pl-p" value={provider} onChange={(e) => setProvider(e.target.value)}>
            {providers.map((p) => <option key={p.id} value={p.id} disabled={!p.configured}>{p.label}{p.configured ? '' : ' (sem chave)'}</option>)}
          </select></div>
      </div>
      <div className="field">
        <label>Posts por semana em cada canal (deixe 0 nos que não usa)</label>
        <div className="channel-grid">
          {opts.channels.map((c) => (
            <label key={c.id} className="channel-qty">
              <span>{c.label}</span>
              <input type="number" min={0} max={14} value={perWeek[c.id] ?? 0}
                onChange={(e) => setPerWeek((cur) => ({ ...cur, [c.id]: Math.max(0, Math.min(14, Number(e.target.value) || 0)) }))} />
            </label>
          ))}
        </div>
      </div>
      <div className="field"><label htmlFor="pl-o">Objetivos do período (opcional)</label>
        <textarea id="pl-o" value={objectives} onChange={(e) => setObjectives(e.target.value)} maxLength={2000} style={{ minHeight: 60 }}
          placeholder="Ex.: divulgar o curso de neurologia de março; levar tráfego para os artigos do site" /></div>
      <button className="primary" type="submit" disabled={busy || channels.length === 0 || !provider}>{busy ? 'Planejando… (até 1 minuto)' : 'Sugerir calendário'}</button>
      {error && <div className="alert error" style={{ marginTop: 12 }}>{error}</div>}
      {result && (
        <div className="alert success" style={{ marginTop: 12 }}>
          {result.created} post(s) sugerido(s) entraram no calendário como ideia.
          {result.warnings.length > 0 && <ul style={{ margin: '6px 0 0', paddingLeft: 18 }}>{result.warnings.map((w) => <li key={w}>{w}</li>)}</ul>}
        </div>
      )}
    </form>
  );
}

function PostEditor({ post, defaultDate, opts, onClose, onSaved }: {
  post: Post | null; defaultDate: string; opts: Options; onClose: () => void; onSaved: (p: Post) => void;
}) {
  const { can } = useAuth();
  const editable = can('marketing.edit');
  const baseValue = post?.catalog_item_id ? `c:${post.catalog_item_id}` : post?.trend_request_id ? `t:${post.trend_request_id}:${post.trend_index}` : post?.article_id ? `a:${post.article_id}` : '';
  const [f, setF] = useState({
    channel: post?.channel ?? 'instagram', planned_date: post?.planned_date ?? defaultDate, topic: post?.topic ?? '', objective: post?.objective ?? '',
    format: post?.format ?? '', angle: post?.angle ?? '', notes: post?.notes ?? '', base: baseValue,
  });
  const [url, setUrl] = useState(post?.published_url ?? '');
  const [extra, setExtra] = useState('');
  const [providers, setProviders] = useState<ProviderInfo[]>([]);
  const [provider, setProvider] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [msg, setMsg] = useState<string | null>(null);

  useEffect(() => {
    if (!can('ai.use')) return;
    api<{ providers: ProviderInfo[] }>('/ai/providers').then((r) => {
      setProviders(r.providers);
      const conf = r.providers.filter((p) => p.configured);
      setProvider(conf.find((p) => p.id === 'anthropic')?.id ?? conf[0]?.id ?? '');
    }).catch(() => {});
  }, [can]);

  const set = (k: keyof typeof f) => (e: { target: { value: string } }) => { setF((cur) => ({ ...cur, [k]: e.target.value })); setMsg(null); };
  const baseFields = () => {
    const [kind, a, b] = f.base.split(':');
    return {
      catalog_item_id: kind === 'c' ? a : null,
      trend_request_id: kind === 't' ? a : null,
      trend_index: kind === 't' ? Number(b) : null,
      article_id: kind === 'a' ? a : null,
    };
  };
  const dirty = !post || JSON.stringify({ channel: post.channel, planned_date: post.planned_date, topic: post.topic, objective: post.objective, format: post.format, angle: post.angle, notes: post.notes, base: baseValue })
    !== JSON.stringify(f);

  const run = async (fn: () => Promise<Post>, ok: string) => {
    setBusy(true);
    setError(null);
    setMsg(null);
    try {
      const p = await fn();
      onSaved(p);
      setMsg(ok);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const save = (e: FormEvent) => {
    e.preventDefault();
    const { base: _b, ...fields } = f;
    const body = { ...fields, ...baseFields() };
    run(async () => post
      ? (await api<{ post: Post }>(`/marketing/posts/${post.id}`, { method: 'PUT', body: { version: post.version, ...body } })).post
      : (await api<{ post: Post }>('/marketing/posts', { method: 'POST', body })).post, 'Post salvo.');
  };
  const setStatus = (status: PostStatus) => run(async () =>
    (await api<{ post: Post }>(`/marketing/posts/${post!.id}`, { method: 'PUT', body: { version: post!.version, status, ...(status === 'published' ? { published_url: url } : {}) } })).post,
  `Situação: ${STATUS[status].label}.`);
  const generate = () => run(async () =>
    (await api<{ post: Post }>(`/marketing/posts/${post!.id}/generate`, { method: 'POST', body: { provider, extra } })).post,
  'Texto criado como rascunho na Central de Conteúdo.');

  const approved = post?.content_status === 'approved' || post?.content_status === 'published';
  const canGenerate = post && can('ai.use') && can('content.edit') && editable && !['published', 'cancelled'].includes(post.status)
    && (!post.content_item_id || post.content_status === 'rejected');

  return (
    <div className="card post-editor">
      <div className="row" style={{ marginBottom: 10 }}>
        <h2 style={{ margin: 0 }}>{post ? 'Post' : 'Novo post'}</h2>
        {post && <span className={`badge ${STATUS[post.status].cls}`}>{STATUS[post.status].label}</span>}
        <span className="spacer" />
        <button type="button" onClick={onClose}>Fechar</button>
      </div>
      {error && <div className="alert error">{error}</div>}
      {msg && <div className="alert success">{msg}</div>}
      <form onSubmit={save}>
        <fieldset disabled={!editable || busy} style={{ border: 0, padding: 0, margin: 0 }}>
          <div className="grid grid-3">
            <div className="field"><label htmlFor="pe-ch">Canal</label>
              <select id="pe-ch" value={f.channel} onChange={set('channel')}>{opts.channels.map((c) => <option key={c.id} value={c.id}>{c.label}</option>)}</select></div>
            <div className="field"><label htmlFor="pe-d">Data</label><input id="pe-d" type="date" value={f.planned_date} onChange={set('planned_date')} required /></div>
            <div className="field"><label htmlFor="pe-fmt">Formato</label><input id="pe-fmt" value={f.format} onChange={set('format')} maxLength={100} placeholder="Ex.: carrossel, reels, texto" /></div>
          </div>
          <div className="field"><label htmlFor="pe-t">Tema *</label><input id="pe-t" value={f.topic} onChange={set('topic')} required minLength={3} maxLength={300} /></div>
          <div className="grid grid-3">
            <div className="field"><label htmlFor="pe-o">Objetivo</label><input id="pe-o" value={f.objective} onChange={set('objective')} maxLength={200} placeholder="Ex.: educar, divulgar curso" /></div>
            <div className="field" style={{ gridColumn: 'span 2' }}><label htmlFor="pe-a">Abordagem / gancho</label><input id="pe-a" value={f.angle} onChange={set('angle')} maxLength={500} /></div>
          </div>
          <div className="field">
            <label htmlFor="pe-b">Material de base (a IA só usa fatos daqui)</label>
            <select id="pe-b" value={f.base} onChange={set('base')}>
              <option value="">Nenhum</option>
              {opts.material.catalog.length > 0 && <optgroup label="Cursos e eBooks">{opts.material.catalog.map((c) => <option key={c.id} value={`c:${c.id}`}>{c.title}</option>)}</optgroup>}
              {opts.material.trends.length > 0 && <optgroup label="Tendências pesquisadas">{opts.material.trends.map((t) => <option key={`${t.requestId}-${t.index}`} value={`t:${t.requestId}:${t.index}`}>{t.title} ({t.report})</option>)}</optgroup>}
              {opts.material.articles.length > 0 && <optgroup label="Artigos aprovados">{opts.material.articles.map((a) => <option key={a.id} value={`a:${a.id}`}>{a.title}</option>)}</optgroup>}
              {/* material que saiu da lista (ex.: arquivado) continua visível */}
              {post && baseValue && !(opts.material.catalog.some((c) => `c:${c.id}` === baseValue) || opts.material.trends.some((t) => `t:${t.requestId}:${t.index}` === baseValue) || opts.material.articles.some((a) => `a:${a.id}` === baseValue)) && (
                <option value={baseValue}>{baseLabel(post) ?? 'Material atual'}</option>
              )}
            </select>
          </div>
          <div className="field"><label htmlFor="pe-n">Notas</label><textarea id="pe-n" value={f.notes} onChange={set('notes')} maxLength={3000} style={{ minHeight: 50 }} /></div>
          {editable && <button className="primary" type="submit" disabled={busy || !dirty || f.topic.trim().length < 3}>{post ? 'Salvar alterações' : 'Criar post'}</button>}
        </fieldset>
      </form>

      {post && (
        <div className="stack" style={{ marginTop: 16 }}>
          <div className="post-text">
            <strong>Texto do post: </strong>
            {post.content_item_id && post.content_status
              ? <><Link to={`/conteudos/${post.content_item_id}`}>{post.content_title}</Link> <span className={`badge ${STATUS_INFO[post.content_status].cls}`}>{STATUS_INFO[post.content_status].label}</span>
                {!approved && post.content_status !== 'rejected' && <div className="small text-2" style={{ marginTop: 4 }}>Revise, envie para revisão e aprove na Central de Conteúdo. Só então o post pode ficar pronto.</div>}</>
              : <span className="muted">ainda não escrito.</span>}
          </div>
          {editable && !['published', 'cancelled'].includes(post.status) && (!post.content_item_id || post.content_status === 'rejected') && (
            <LinkContent post={post} onSaved={onSaved} />
          )}
          {editable && !['published', 'cancelled'].includes(post.status) && (
            <ImageIA post={post} onSaved={onSaved} />
          )}
          {editable && !['published', 'cancelled'].includes(post.status) && (
            <CarouselIA post={post} onSaved={onSaved} />
          )}
          {editable && !['published', 'cancelled'].includes(post.status) && (
            <VideoIA post={post} onSaved={onSaved} />
          )}

          {canGenerate && (
            <div className="row">
              <select value={provider} onChange={(e) => setProvider(e.target.value)} style={{ width: 'auto' }} aria-label="IA que escreve">
                {providers.map((p) => <option key={p.id} value={p.id} disabled={!p.configured}>{p.label}{p.configured ? '' : ' (sem chave)'}</option>)}
              </select>
              <input value={extra} onChange={(e) => setExtra(e.target.value)} maxLength={2000} placeholder="Orientação extra (opcional)" style={{ flex: 1, minWidth: 200 }} />
              <button type="button" className="primary" onClick={generate} disabled={busy || dirty || !provider}>{busy ? 'Escrevendo…' : 'Gerar texto com IA'}</button>
            </div>
          )}
          {canGenerate && dirty && <span className="small text-2">Salve as alterações antes de gerar o texto.</span>}

          {editable && (
            <div className="row">
              {post.status !== 'ready' && post.status !== 'published' && <button type="button" onClick={() => setStatus('ready')} disabled={busy || !approved} title={approved ? '' : 'Precisa do texto aprovado'}>Marcar como pronto</button>}
              {(post.status === 'ready' || post.status === 'published') && (
                <>
                  <input type="url" value={url} onChange={(e) => setUrl(e.target.value)} placeholder="Endereço do post publicado (https://…)" style={{ flex: 1, minWidth: 220 }} />
                  <button type="button" onClick={() => setStatus('published')} disabled={busy || !url.trim()}>{post.status === 'published' ? 'Atualizar endereço' : 'Marcar como publicado'}</button>
                </>
              )}
              {post.status !== 'cancelled' && post.status !== 'published' && <button type="button" onClick={() => setStatus('cancelled')} disabled={busy}>Cancelar post</button>}
              {post.status === 'cancelled' && <button type="button" onClick={() => setStatus('idea')} disabled={busy}>Reativar como ideia</button>}
            </div>
          )}
          {post.status === 'published' && post.published_url && <p className="small" style={{ margin: 0 }}>Publicado em: <a href={post.published_url} target="_blank" rel="noopener noreferrer">{post.published_url}</a></p>}
          {can('marketing.publish') && <BufferPanel post={post} approved={approved} onSaved={onSaved} />}
        </div>
      )}
    </div>
  );
}

/** Envio do post aprovado ao Buffer, que publica na rede no horário marcado. */
function BufferPanel({ post, approved, onSaved }: { post: Post; approved: boolean; onSaved: (p: Post) => void }) {
  const [channels, setChannels] = useState<BufferChannel[] | null>(null);
  const [configured, setConfigured] = useState(true);
  const [channelId, setChannelId] = useState('');
  const [mode, setMode] = useState<'addToQueue' | 'customScheduled' | 'shareNow'>('customScheduled');
  const [when, setWhen] = useState(`${post.planned_date}T10:00`);
  const [imageUrl, setImageUrl] = useState(post.media_url ?? '');
  const [igType, setIgType] = useState<'post' | 'story' | 'reel'>('post');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [msg, setMsg] = useState<string | null>(null);

  const loadChannels = useCallback((fresh = false) => {
    api<{ configured: boolean; channels: BufferChannel[] }>(`/marketing/buffer/channels${fresh ? '?fresh=1' : ''}`).then((r) => {
      setConfigured(r.configured); setChannels(r.channels);
      const usable = r.channels.filter((c) => c.usable);
      setChannelId((cur) => cur || (usable.find((c) => c.service === post.channel) ?? usable[0])?.id || '');
    }).catch((e) => setError((e as Error).message));
  }, [post.channel]);
  useEffect(() => { loadChannels(); }, [loadChannels]);

  const reload = async () => onSaved((await api<{ post: Post }>(`/marketing/posts/${post.id}`)).post);
  const run = async (fn: () => Promise<string>) => {
    setBusy(true); setError(null); setMsg(null);
    try { setMsg(await fn()); await reload(); } catch (e) { setError((e as Error).message); await reload().catch(() => {}); } finally { setBusy(false); }
  };
  const channel = channels?.find((c) => c.id === channelId);
  const isInstagram = channel?.service === 'instagram';
  const active = post.buffer_post_id && post.buffer_status && !['error', 'removed'].includes(post.buffer_status);

  const send = () => run(async () => {
    const target = `${channel?.name} (${SERVICE_LABEL[channel?.service ?? ''] ?? channel?.service})`;
    const whenTxt = mode === 'shareNow' ? 'AGORA' : mode === 'addToQueue' ? 'no próximo horário livre da fila do Buffer' : `em ${new Date(when).toLocaleString('pt-BR', { dateStyle: 'short', timeStyle: 'short' })}`;
    if (!window.confirm(`Enviar este post aprovado para ${target}, para publicar ${whenTxt}?`)) return 'Envio cancelado.';
    const dueAt = mode === 'customScheduled' ? new Date(when).toISOString() : null;
    await api(`/marketing/posts/${post.id}/buffer`, { method: 'POST', body: { version: post.version, channelId, mode, dueAt, imageUrl, instagramType: igType } });
    return mode === 'shareNow' ? 'Enviado. O Buffer está publicando agora.' : 'Enviado ao Buffer e agendado.';
  });
  const refresh = () => run(async () => {
    const r = await api<{ removed?: boolean }>(`/marketing/posts/${post.id}/buffer/refresh`, { method: 'POST' });
    return r.removed ? 'O post não existe mais no Buffer (foi removido lá).' : 'Situação atualizada.';
  });
  const remove = () => run(async () => {
    if (!window.confirm('Tirar este post da programação do Buffer? Ele não será publicado.')) return 'Nada foi alterado.';
    await api(`/marketing/posts/${post.id}/buffer`, { method: 'DELETE' });
    return 'Removido do Buffer. Você pode enviar de novo quando quiser.';
  });

  return (
    <div className="card stack" style={{ background: 'var(--surface-2)', marginTop: 4 }}>
      <div className="row"><strong>Publicar nas redes (Buffer)</strong><span className="spacer" />
        {post.buffer_status && <span className={`badge ${BUFFER_STATUS[post.buffer_status]?.cls ?? 'neutral'}`}>{BUFFER_STATUS[post.buffer_status]?.label ?? post.buffer_status}</span>}</div>
      {error && <div className="alert error small">{error}</div>}
      {msg && <div className="alert success small">{msg}</div>}
      {!configured && <p className="small text-2" style={{ margin: 0 }}>O Buffer ainda não está ligado: cole a chave em <code>BUFFER_API_KEY</code> (EDITAR-CHAVES.bat) e reinicie o sistema.</p>}

      {active ? (
        <div className="stack">
          <p className="small" style={{ margin: 0 }}>
            {post.buffer_channel_name} ({SERVICE_LABEL[post.buffer_service ?? ''] ?? post.buffer_service})
            {post.buffer_due_at && post.buffer_status !== 'sent' ? ` · programado para ${fmtWhen(post.buffer_due_at)}` : ''}
            {post.buffer_sent_at ? ` · enviado ao Buffer em ${fmtWhen(post.buffer_sent_at)}` : ''}
          </p>
          {post.buffer_error && <div className="alert error small">{post.buffer_error}</div>}
          <div className="row">
            <button type="button" onClick={refresh} disabled={busy}>Atualizar situação</button>
            {['scheduled', 'draft', 'needs_approval'].includes(post.buffer_status!) && <button type="button" className="danger" onClick={remove} disabled={busy}>Tirar da programação</button>}
          </div>
        </div>
      ) : configured && (
        !approved ? <p className="small text-2" style={{ margin: 0 }}>Disponível depois que o texto for aprovado na Central de Conteúdo.</p>
        : post.status === 'cancelled' || post.status === 'published' ? null
        : (
          <div className="stack">
            {post.buffer_status === 'error' && post.buffer_error && <div className="alert error small">Última tentativa: {post.buffer_error}</div>}
            <div className="grid grid-3">
              <label className="small">Rede
                <select value={channelId} onChange={(e) => setChannelId(e.target.value)}>
                  <option value="">— escolha —</option>
                  {channels?.map((c) => <option key={c.id} value={c.id} disabled={!c.usable}>{c.name} ({SERVICE_LABEL[c.service] ?? c.service}){c.isDisconnected ? ' — desconectada' : c.isLocked ? ' — bloqueada' : ''}</option>)}
                </select>
              </label>
              <label className="small">Quando
                <select value={mode} onChange={(e) => setMode(e.target.value as typeof mode)}>
                  <option value="customScheduled">Em data e hora marcadas</option>
                  <option value="addToQueue">No próximo horário da fila do Buffer</option>
                  <option value="shareNow">Agora</option>
                </select>
              </label>
              {mode === 'customScheduled' && <label className="small">Data e hora (horário de Brasília)<input type="datetime-local" value={when} onChange={(e) => setWhen(e.target.value)} /></label>}
            </div>
            <div className="grid grid-3">
              <label className="small" style={{ gridColumn: isInstagram ? 'span 2' : 'span 3' }}>Imagem — endereço público (https://…){isInstagram ? ' *' : ' (opcional)'}
                <input type="url" value={imageUrl} onChange={(e) => setImageUrl(e.target.value)} placeholder="https://institutovet-site.pages.dev/…/imagem.jpg" />
              </label>
              {isInstagram && <label className="small">Tipo no Instagram
                <select value={igType} onChange={(e) => setIgType(e.target.value as typeof igType)}><option value="post">Post no feed</option><option value="story">Story</option></select>
              </label>}
            </div>
            {imageUrl.startsWith('https://') && <img src={imageUrl} alt="Prévia da imagem" style={{ maxWidth: 220, maxHeight: 220, borderRadius: 8, border: '1px solid var(--border)' }} />}
            <p className="small text-2" style={{ margin: 0 }}>Vai o texto aprovado, exatamente como está na Central de Conteúdo. O Buffer publica no horário marcado, mesmo com este computador desligado. A imagem precisa continuar no ar até a publicação.</p>
            <div className="row">
              <button type="button" className="primary" onClick={send} disabled={busy || !channelId || (isInstagram && !imageUrl.trim()) || (mode === 'customScheduled' && !when)}>{busy ? 'Enviando…' : 'Enviar ao Buffer'}</button>
              <button type="button" onClick={() => loadChannels(true)} disabled={busy}>Atualizar redes</button>
            </div>
          </div>
        )
      )}
    </div>
  );
}

/** Usa um texto que já existe na Central de Conteúdo (por exemplo, feito no Console). */
function LinkContent({ post, onSaved }: { post: Post; onSaved: (p: Post) => void }) {
  const [items, setItems] = useState<{ id: string; title: string; status: ContentStatus }[] | null>(null);
  const [choice, setChoice] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    api<{ items: { id: string; title: string; status: ContentStatus }[] }>(`/marketing/posts/${post.id}/content-options`)
      .then((r) => setItems(r.items)).catch((e) => setError((e as Error).message));
  }, [post.id]);
  if (!items?.length && !error) return null;
  const link = async () => {
    setBusy(true); setError(null);
    try { onSaved((await api<{ post: Post }>(`/marketing/posts/${post.id}/link-content`, { method: 'POST', body: { version: post.version, contentId: choice } })).post); }
    catch (e) { setError((e as Error).message); } finally { setBusy(false); }
  };
  return (
    <div className="stack">
      {error && <div className="alert error small">{error}</div>}
      {!!items?.length && (
        <div className="row">
          <select value={choice} onChange={(e) => setChoice(e.target.value)} style={{ flex: 1, minWidth: 240 }} aria-label="Usar um texto já existente">
            <option value="">Ou use um texto já existente (Console / Central de Conteúdo)…</option>
            {items.map((i) => <option key={i.id} value={i.id}>{i.title} — {STATUS_INFO[i.status].label}</option>)}
          </select>
          <button type="button" onClick={link} disabled={busy || !choice}>Usar este texto</button>
        </div>
      )}
    </div>
  );
}

/** Imagem gerada por IA para o post. Só depois de aprovada ela fica pronta para o Buffer. */
function ImageIA({ post, onSaved }: { post: Post; onSaved: (p: Post) => void }) {
  const [instructions, setInstructions] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const hasImage = !!post.image_path;
  const approved = !!post.image_approved_at;
  const src = `/api/marketing/posts/${post.id}/image?v=${post.version}`;

  const run = async (path: string, body: Record<string, unknown>) => {
    setBusy(true); setError(null);
    try {
      const r = await api<{ post: Partial<Post> }>(`/marketing/posts/${post.id}/${path}`, { method: 'POST', body });
      onSaved({ ...post, ...r.post } as Post);
    } catch (e) { setError((e as Error).message); } finally { setBusy(false); }
  };

  return (
    <div className="stack">
      <strong>Imagem do post (IA): </strong>
      {hasImage && <img src={src} alt="Imagem gerada para o post" style={{ maxWidth: 320, borderRadius: 8, border: '1px solid #ddd' }} />}
      {hasImage && (
        <div className="small text-2">
          {approved ? 'Imagem aprovada. Já pode ser usada no Buffer.' : 'Imagem ainda não aprovada. Revise e aprove antes de enviar ao Buffer.'}
        </div>
      )}
      {error && <div className="alert error small">{error}</div>}
      <div className="row">
        <input value={instructions} onChange={(e) => setInstructions(e.target.value)} maxLength={500}
          placeholder="Pedido extra para a imagem (opcional)" style={{ flex: 1, minWidth: 200 }} />
        <button type="button" onClick={() => run('generate-image', { version: post.version, instructions })} disabled={busy}>
          {busy ? 'Gerando…' : hasImage ? 'Gerar outra imagem' : 'Gerar imagem'}
        </button>
        {hasImage && !approved && (
          <button type="button" className="primary" onClick={() => run('image/approve', { version: post.version })} disabled={busy}>Aprovar imagem</button>
        )}
      </div>
    </div>
  );
}

type Slide = { id: string; position: number; brief: string; status: 'pending' | 'ready' | 'error'; error: string | null; url: string | null };

/** Carrossel: um slide por linha. A geração roda no servidor e esta tela acompanha até ficar pronta. */
function CarouselIA({ post, onSaved }: { post: Post; onSaved: (p: Post) => void }) {
  const [text, setText] = useState('');
  const [slides, setSlides] = useState<Slide[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [approvedAt, setApprovedAt] = useState<string | null>(post.carousel_approved_at);
  const pending = slides.some((s) => s.status === 'pending');
  const allReady = slides.length > 0 && slides.every((s) => s.status === 'ready');

  const load = useCallback(async () => {
    const r = await api<{ approved_at: string | null; slides: Slide[] }>(`/marketing/posts/${post.id}/carousel`);
    setSlides(r.slides); setApprovedAt(r.approved_at);
  }, [post.id]);

  useEffect(() => { load().catch((e) => setError((e as Error).message)); }, [load]);
  useEffect(() => {
    if (!pending) return;
    const t = setInterval(() => { load().catch(() => undefined); }, 2500);
    return () => clearInterval(t);
  }, [pending, load]);

  const lines = text.split('\n').map((l) => l.trim()).filter(Boolean);
  const generate = async () => {
    setBusy(true); setError(null);
    try {
      await api(`/marketing/posts/${post.id}/carousel`, { method: 'POST', body: { version: post.version, slides: lines } });
      onSaved({ ...post, version: post.version + 1, carousel_approved_at: null } as Post);
      await load();
    } catch (e) { setError((e as Error).message); } finally { setBusy(false); }
  };
  const approve = async () => {
    setBusy(true); setError(null);
    try {
      await api(`/marketing/posts/${post.id}/carousel/approve`, { method: 'POST', body: { version: post.version } });
      onSaved({ ...post, version: post.version + 1, carousel_approved_at: new Date().toISOString() } as Post);
      await load();
    } catch (e) { setError((e as Error).message); } finally { setBusy(false); }
  };

  return (
    <div className="stack">
      <strong>Carrossel (vários slides): </strong>
      {error && <div className="alert error small">{error}</div>}
      <textarea value={text} onChange={(e) => setText(e.target.value)} rows={4} maxLength={4000}
        placeholder={'Um slide por linha, de 2 a 10. Ex.:\nSinais de dor nas costas\nO que fazer em casa\nQuando procurar o veterinário'} />
      <div className="row">
        <button type="button" onClick={generate} disabled={busy || lines.length < 2 || lines.length > 10}>
          {slides.length ? 'Gerar carrossel de novo' : 'Gerar carrossel'} ({lines.length} slide{lines.length === 1 ? '' : 's'})
        </button>
        {allReady && !approvedAt && (
          <button type="button" className="primary" onClick={approve} disabled={busy}>Aprovar carrossel</button>
        )}
      </div>
      {pending && <div className="small text-2">Gerando os slides… a tela atualiza sozinha.</div>}
      {allReady && <div className="small text-2">{approvedAt ? 'Carrossel aprovado.' : 'Todos os slides prontos. Revise e aprove.'}</div>}
      {slides.length > 0 && (
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(150px, 1fr))', gap: 8 }}>
          {slides.map((s) => (
            <div key={s.id} className="small">
              <div className="text-2">{s.position}. {s.brief}</div>
              {s.status === 'ready' && s.url && <img src={s.url} alt={`Slide ${s.position}`} style={{ width: '100%', borderRadius: 6, border: '1px solid #ddd' }} />}
              {s.status === 'pending' && <div className="muted">Gerando…</div>}
              {s.status === 'error' && <div className="alert error small">{s.error}</div>}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

/** Vídeo do post (MP4 vertical 9:16). Mostra a prévia como aparece no celular e exige aprovação antes do envio. */
function VideoIA({ post, onSaved }: { post: Post; onSaved: (p: Post) => void }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const approved = !!post.video_approved_at;
  const src = `/api/marketing/posts/${post.id}/video?v=${post.version}`;

  const upload = async (file: File) => {
    setBusy(true); setError(null);
    try {
      const res = await fetch(`/api/marketing/posts/${post.id}/video?version=${post.version}`, {
        method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'video/mp4' }, body: file,
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error ?? `Erro ${res.status}`);
      onSaved({ ...post, ...data.post } as Post);
    } catch (e) { setError((e as Error).message); } finally { setBusy(false); }
  };
  const approve = async () => {
    setBusy(true); setError(null);
    try {
      const r = await api<{ post: Partial<Post> }>(`/marketing/posts/${post.id}/video/approve`, { method: 'POST', body: { version: post.version } });
      onSaved({ ...post, ...r.post } as Post);
    } catch (e) { setError((e as Error).message); } finally { setBusy(false); }
  };

  const [gen, setGen] = useState<'idle' | 'running'>('idle');
  const [genInstructions, setGenInstructions] = useState('');

  /** Gera o comercial de 15 s com IA e acompanha até terminar; ao final, recarrega o post com o vídeo novo. */
  const generate = async () => {
    setGen('running'); setError(null);
    try {
      await api(`/marketing/posts/${post.id}/comercial`, { method: 'POST', body: { version: post.version, instructions: genInstructions } });
      for (;;) {
        await new Promise((r) => setTimeout(r, 3000));
        const st = await api<{ state: string; message: string | null }>(`/marketing/posts/${post.id}/comercial/status`);
        if (st.state === 'ready') {
          const fresh = await api<{ post?: Post } & Partial<Post>>(`/marketing/posts/${post.id}`);
          onSaved({ ...post, ...(fresh.post ?? fresh) } as Post);
          break;
        }
        if (st.state === 'error') throw new Error(st.message ?? 'Falha ao gerar o comercial.');
      }
    } catch (e) { setError((e as Error).message); } finally { setGen('idle'); }
  };

  return (
    <div className="stack">
      <strong>Vídeo do post (MP4 vertical, 9:16, até 15 segundos): </strong>
      <div className="stack small">
        <textarea rows={2} placeholder="Instruções para o comercial (opcional), ex.: tom mais leve, foco em cães idosos" value={genInstructions}
          onChange={(e) => setGenInstructions(e.target.value)} disabled={gen === 'running'} />
        <div className="row">
          <button type="button" onClick={generate} disabled={busy || gen === 'running' || !post.content_item_id}>
            {gen === 'running' ? 'Gerando comercial… (pode levar 1 a 2 min)' : 'Gerar comercial com IA (15 s)'}
          </button>
        </div>
      </div>
      {error && <div className="alert error small">{error}</div>}
      {post.video_path && (
        <>
          <video src={src} controls playsInline style={{ width: 270, aspectRatio: '9 / 16', background: '#000', borderRadius: 10 }} />
          <div className="small text-2">{approved ? 'Vídeo aprovado.' : 'Assista como aparece no celular. Aprove antes de qualquer envio.'}</div>
        </>
      )}
      <div className="row">
        <label className="small">
          <input type="file" accept="video/mp4" disabled={busy} onChange={(e) => { const f = e.target.files?.[0]; if (f) void upload(f); e.target.value = ''; }} />
        </label>
        {post.video_path && !approved && (
          <button type="button" className="primary" onClick={approve} disabled={busy}>Aprovar vídeo</button>
        )}
      </div>
    </div>
  );
}
