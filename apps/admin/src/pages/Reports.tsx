import { useCallback, useEffect, useMemo, useState } from 'react';
import { api, type ProviderInfo } from '../lib/api';
import { useAuth } from '../lib/auth';
import { fmtMs, fmtNumber, PROVIDER_SHORT } from '../lib/format';
import { STATUS_INFO, TYPE_LABEL, downloadText, renderMarkdown, type ContentStatus, type ContentType } from '../lib/content';
import { LineChart } from '../components/LineChart';
import { CopyButton } from '../components/ResponseCard';

interface Headline { aiRequests: number; aiFailureRate: number | null; tokens: number; costUsd: number | null; contentsCreated: number; approvals: number; postsPublished: number; researches: number }
interface ModelUsage { provider: string; model: string; responses: number; errors: number; inputTokens: number; outputTokens: number; avgLatencyMs: number | null; costUsd: number | null; priced: boolean }
interface Metrics {
  period: { from: string; to: string };
  ai: {
    requests: number; failedRequests: number;
    byMode: { mode: string; requests: number; failed: number }[];
    byProvider: { provider: string; responses: number; errors: number; inputTokens: number; outputTokens: number; avgLatencyMs: number | null; searches: number }[];
    byModel: ModelUsage[]; costUsd: number | null; unpricedModels: string[]; searches: number;
    topErrors: { error: string; n: number }[]; daily: { day: string; responses: number; errors: number }[];
  };
  content: { createdByType: { type: ContentType; n: number }[]; created: number; submitted: number; approved: number; rejected: number; changesRequested: number; published: number; medianHoursToApproval: number | null; nowByStatus: { status: ContentStatus; n: number }[] };
  marketing: { planned: number; byStatus: { status: string; n: number }[]; byChannel: { channel: string; planned: number; published: number }[]; overdue: number };
  catalog: { byKindStatus: { kind: string; status: string; n: number }[]; textsGenerated: number };
  research: { runs: number; completed: number; trends: number; sources: number };
  team: { user: string; actions: number; aiRequests: number; contentsCreated: number; approvals: number }[];
}
interface Overview { metrics: Metrics; headline: Headline; previous: { period: { from: string; to: string }; headline: Headline } }
interface Price { model: string; provider: string | null; input_usd_per_mtok: number | null; output_usd_per_mtok: number | null; source_note: string | null }

const MODE: Record<string, string> = { single: 'Uma IA (Console e módulos)', collaborative: 'Colaborativa (agente diretor)', pipeline: 'Produção de artigo', research: 'Pesquisa de tendências' };
const CHANNEL: Record<string, string> = { instagram: 'Instagram', facebook: 'Facebook', linkedin: 'LinkedIn', youtube: 'YouTube', tiktok: 'TikTok', whatsapp: 'WhatsApp', email: 'E-mail', blog: 'Blog', outro: 'Outro' };
const CAT_STATUS: Record<string, string> = { draft: 'em preparação', active: 'à venda', archived: 'arquivado' };

const iso = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
const fmtDate = (s: string) => { const [y, m, d] = s.split('-'); return `${d}/${m}/${y}`; };
const usd = (v: number | null) => (v === null ? '—' : v.toLocaleString('pt-BR', { style: 'currency', currency: 'USD', minimumFractionDigits: 2, maximumFractionDigits: v < 1 ? 4 : 2 }));

function presets() {
  const t = new Date();
  return [
    { label: 'Este mês', from: iso(new Date(t.getFullYear(), t.getMonth(), 1)), to: iso(t) },
    { label: 'Mês passado', from: iso(new Date(t.getFullYear(), t.getMonth() - 1, 1)), to: iso(new Date(t.getFullYear(), t.getMonth(), 0)) },
    { label: 'Últimos 30 dias', from: iso(new Date(t.getFullYear(), t.getMonth(), t.getDate() - 29)), to: iso(t) },
    { label: 'Últimos 90 dias', from: iso(new Date(t.getFullYear(), t.getMonth(), t.getDate() - 89)), to: iso(t) },
  ];
}

function Delta({ now, before, invert = false, unit = '' }: { now: number | null; before: number | null; invert?: boolean; unit?: string }) {
  if (now === null || before === null) return <span className="stat-sub">sem comparação</span>;
  const d = Math.round((now - before) * 10) / 10;
  if (d === 0) return <span className="stat-sub">igual ao período anterior</span>;
  const good = invert ? d < 0 : d > 0;
  return <span className="stat-sub" style={{ color: good ? 'var(--good)' : 'var(--text-2)' }}>{d > 0 ? '▲' : '▼'} {fmtNumber(Math.abs(d))}{unit} vs. período anterior ({fmtNumber(before)}{unit})</span>;
}

export function ReportsPage() {
  const { can } = useAuth();
  const p0 = presets()[0]!;
  const [range, setRange] = useState({ from: p0.from, to: p0.to });
  const [data, setData] = useState<Overview | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      setData(await api<Overview>(`/reports/overview?from=${range.from}&to=${range.to}`));
      setError(null);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setLoading(false);
    }
  }, [range]);
  useEffect(() => { load(); }, [load]);

  const m = data?.metrics;
  const h = data?.headline;
  const prev = data?.previous.headline;

  const exportCsv = () => {
    if (!m) return;
    const rows: (string | number | null)[][] = [
      ['Relatório gerencial INSTITUTOVET AI', `${fmtDate(m.period.from)} a ${fmtDate(m.period.to)}`],
      [],
      ['Indicador', 'Período', 'Período anterior'],
      ['Solicitações às IAs', h!.aiRequests, prev!.aiRequests],
      ['Taxa de falha (%)', h!.aiFailureRate, prev!.aiFailureRate],
      ['Tokens', h!.tokens, prev!.tokens],
      ['Custo estimado (US$, só modelos com preço)', h!.costUsd, prev!.costUsd],
      ['Conteúdos criados', h!.contentsCreated, prev!.contentsCreated],
      ['Aprovações', h!.approvals, prev!.approvals],
      ['Posts publicados', h!.postsPublished, prev!.postsPublished],
      ['Pesquisas de tendências concluídas', h!.researches, prev!.researches],
      [],
      ['Modelo', 'IA', 'Respostas', 'Erros', 'Tokens de entrada', 'Tokens de saída', 'Custo (US$)'],
      ...m.ai.byModel.map((x) => [x.model, x.provider, x.responses, x.errors, x.inputTokens, x.outputTokens, x.costUsd]),
      [],
      ['Canal', 'Posts planejados', 'Publicados'],
      ...m.marketing.byChannel.map((c) => [CHANNEL[c.channel] ?? c.channel, c.planned, c.published]),
      [],
      ['Pessoa', 'Ações registradas', 'Solicitações às IAs', 'Conteúdos criados', 'Aprovações'],
      ...m.team.map((t) => [t.user, t.actions, t.aiRequests, t.contentsCreated, t.approvals]),
      [],
      ['Dia', 'Respostas das IAs', 'Erros'],
      ...m.ai.daily.map((d) => [d.day, d.responses, d.errors]),
    ];
    const cell = (v: string | number | null) => {
      if (v === null || v === undefined) return '';
      const s = typeof v === 'number' ? String(v).replace('.', ',') : v;
      return /[";\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
    };
    // Ponto e vírgula + BOM: abre direto no Excel em português.
    downloadText(`relatorio-${m.period.from}-a-${m.period.to}.csv`, `﻿${rows.map((r) => r.map(cell).join(';')).join('\r\n')}`, 'text/csv');
  };

  return (
    <div className="stack">
      <div className="page-head">
        <div>
          <h1>Relatórios gerenciais</h1>
          <p>Uso e custo das IAs, produção de conteúdo, marketing e atividade da equipe no período, comparados com o período anterior de mesmo tamanho. Tudo vem dos registros do sistema.</p>
        </div>
        {m && <button type="button" onClick={exportCsv}>Exportar planilha (CSV)</button>}
      </div>

      <div className="card">
        <div className="row">
          {presets().map((p) => (
            <button key={p.label} type="button" className={range.from === p.from && range.to === p.to ? 'primary' : ''} onClick={() => setRange({ from: p.from, to: p.to })}>{p.label}</button>
          ))}
          <span className="spacer" />
          <label className="row small" style={{ margin: 0 }}>De <input type="date" value={range.from} onChange={(e) => e.target.value && setRange((r) => ({ ...r, from: e.target.value }))} style={{ width: 'auto' }} /></label>
          <label className="row small" style={{ margin: 0 }}>até <input type="date" value={range.to} onChange={(e) => e.target.value && setRange((r) => ({ ...r, to: e.target.value }))} style={{ width: 'auto' }} /></label>
        </div>
        {data && <p className="small text-2" style={{ margin: '8px 0 0' }}>Comparado com {fmtDate(data.previous.period.from)} a {fmtDate(data.previous.period.to)}.{loading && ' Atualizando…'}</p>}
      </div>

      {error && <div className="alert error">{error}</div>}
      {!m && !error && <p className="muted">Carregando…</p>}

      {m && h && prev && (
        <>
          <div className="grid grid-4">
            <div className="card"><div className="stat-label">Solicitações às IAs</div><div className="stat-value">{fmtNumber(h.aiRequests)}</div><Delta now={h.aiRequests} before={prev.aiRequests} /></div>
            <div className="card"><div className="stat-label">Taxa de falha</div><div className="stat-value">{h.aiFailureRate === null ? '—' : `${fmtNumber(h.aiFailureRate)}%`}</div><Delta now={h.aiFailureRate} before={prev.aiFailureRate} invert unit=" p.p." /></div>
            <div className="card"><div className="stat-label">Tokens (entrada + saída)</div><div className="stat-value">{fmtNumber(h.tokens)}</div><Delta now={h.tokens} before={prev.tokens} invert /></div>
            <div className="card">
              <div className="stat-label">Custo estimado das IAs</div>
              <div className="stat-value">{usd(h.costUsd)}</div>
              <span className="stat-sub">{h.costUsd === null ? 'cadastre os preços abaixo para estimar' : m.ai.unpricedModels.length || m.ai.searches ? 'parcial: veja os avisos abaixo' : 'com os preços cadastrados'}</span>
            </div>
            <div className="card"><div className="stat-label">Conteúdos criados</div><div className="stat-value">{fmtNumber(h.contentsCreated)}</div><Delta now={h.contentsCreated} before={prev.contentsCreated} /></div>
            <div className="card"><div className="stat-label">Aprovações</div><div className="stat-value">{fmtNumber(h.approvals)}</div><Delta now={h.approvals} before={prev.approvals} /></div>
            <div className="card"><div className="stat-label">Posts publicados</div><div className="stat-value">{fmtNumber(h.postsPublished)}</div><Delta now={h.postsPublished} before={prev.postsPublished} /></div>
            <div className="card"><div className="stat-label">Pesquisas de tendências</div><div className="stat-value">{fmtNumber(h.researches)}</div><Delta now={h.researches} before={prev.researches} /></div>
          </div>

          {(m.ai.unpricedModels.length > 0 || m.ai.searches > 0) && (
            <div className="alert info small">
              {m.ai.unpricedModels.length > 0 && <>Sem preço cadastrado (fora da estimativa): <strong>{m.ai.unpricedModels.join(', ')}</strong>. </>}
              {m.ai.searches > 0 && <>As IAs fizeram <strong>{fmtNumber(m.ai.searches)}</strong> busca(s) na internet, que os fornecedores cobram à parte e não entram na estimativa. </>}
              Confira o valor exato nas faturas de cada fornecedor.
            </div>
          )}

          <div className="card">
            <h2>Respostas das IAs por dia</h2>
            <LineChart days={m.ai.daily.map((d) => d.day)} series={[
              { key: 'ok', label: 'Respostas', color: 'var(--series-1)', values: m.ai.daily.map((d) => d.responses) },
              { key: 'err', label: 'Erros', color: 'var(--series-2)', values: m.ai.daily.map((d) => d.errors) },
            ]} />
          </div>

          <div className="card table-wrap">
            <h2>Uso por modelo</h2>
            <table>
              <thead><tr><th>Modelo</th><th>IA</th><th className="num">Respostas</th><th className="num">Erros</th><th className="num">Tokens entrada</th><th className="num">Tokens saída</th><th className="num">Latência média</th><th className="num">Custo (US$)</th></tr></thead>
              <tbody>
                {m.ai.byModel.length === 0 && <tr><td colSpan={8} className="empty">Nenhuma chamada às IAs no período.</td></tr>}
                {m.ai.byModel.map((x) => (
                  <tr key={`${x.provider}-${x.model}`}>
                    <td className="mono small">{x.model}</td><td>{PROVIDER_SHORT[x.provider] ?? x.provider}</td>
                    <td className="num">{fmtNumber(x.responses)}</td><td className="num">{fmtNumber(x.errors)}</td>
                    <td className="num">{fmtNumber(x.inputTokens)}</td><td className="num">{fmtNumber(x.outputTokens)}</td>
                    <td className="num">{fmtMs(x.avgLatencyMs)}</td><td className="num">{x.priced ? usd(x.costUsd) : <span className="muted">sem preço</span>}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          <div className="grid grid-2">
            <div className="card table-wrap">
              <h2>Por tipo de uso</h2>
              <table>
                <thead><tr><th>Uso</th><th className="num">Solicitações</th><th className="num">Falhas</th></tr></thead>
                <tbody>
                  {m.ai.byMode.length === 0 && <tr><td colSpan={3} className="empty">Sem uso no período.</td></tr>}
                  {m.ai.byMode.map((x) => <tr key={x.mode}><td>{MODE[x.mode] ?? x.mode}</td><td className="num">{fmtNumber(x.requests)}</td><td className="num">{fmtNumber(x.failed)}</td></tr>)}
                </tbody>
              </table>
            </div>
            <div className="card">
              <h2>Erros mais frequentes</h2>
              {m.ai.topErrors.length === 0 ? <p className="muted small">Nenhum erro no período.</p> : (
                <ul className="small" style={{ margin: 0, paddingLeft: 18 }}>{m.ai.topErrors.map((e) => <li key={e.error}><strong>{e.n}×</strong> {e.error}</li>)}</ul>
              )}
            </div>
          </div>

          <div className="grid grid-2">
            <div className="card">
              <h2>Produção de conteúdo</h2>
              <dl className="kv">
                <dt>Criados</dt><dd>{fmtNumber(m.content.created)}{m.content.createdByType.length > 0 && <span className="text-2 small"> ({m.content.createdByType.map((t) => `${TYPE_LABEL[t.type] ?? t.type}: ${t.n}`).join(' · ')})</span>}</dd>
                <dt>Enviados para revisão</dt><dd>{fmtNumber(m.content.submitted)}</dd>
                <dt>Aprovados</dt><dd>{fmtNumber(m.content.approved)}</dd>
                <dt>Ajustes pedidos</dt><dd>{fmtNumber(m.content.changesRequested)}</dd>
                <dt>Recusados</dt><dd>{fmtNumber(m.content.rejected)}</dd>
                <dt>Marcados como publicados</dt><dd>{fmtNumber(m.content.published)}</dd>
                <dt>Tempo até aprovar (mediana)</dt><dd>{m.content.medianHoursToApproval === null ? '—' : `${fmtNumber(m.content.medianHoursToApproval)} h desde o primeiro envio`}</dd>
              </dl>
              <div className="row small" style={{ marginTop: 10 }}>
                <span className="text-2">Situação atual:</span>
                {m.content.nowByStatus.length === 0 ? <span className="muted">nenhum conteúdo</span> : m.content.nowByStatus.map((s) => (
                  <span key={s.status}><span className={`badge ${STATUS_INFO[s.status]?.cls ?? 'neutral'}`}>{STATUS_INFO[s.status]?.label ?? s.status}</span> {s.n}</span>
                ))}
              </div>
            </div>
            <div className="card table-wrap">
              <h2>Marketing</h2>
              {m.marketing.overdue > 0 && <div className="alert error small">{m.marketing.overdue} post(s) com data já passada ainda não publicado(s).</div>}
              <table>
                <thead><tr><th>Canal</th><th className="num">Planejados</th><th className="num">Publicados</th></tr></thead>
                <tbody>
                  {m.marketing.byChannel.length === 0 && <tr><td colSpan={3} className="empty">Nenhum post com data no período.</td></tr>}
                  {m.marketing.byChannel.map((c) => <tr key={c.channel}><td>{CHANNEL[c.channel] ?? c.channel}</td><td className="num">{c.planned}</td><td className="num">{c.published}</td></tr>)}
                </tbody>
              </table>
            </div>
          </div>

          <div className="grid grid-2">
            <div className="card">
              <h2>Pesquisas e catálogo</h2>
              <dl className="kv">
                <dt>Pesquisas de tendências</dt><dd>{m.research.completed} concluída(s) de {m.research.runs}</dd>
                <dt>Tendências encontradas</dt><dd>{fmtNumber(m.research.trends)} (com {fmtNumber(m.research.sources)} página(s) de fonte)</dd>
                <dt>Textos de cursos/eBooks gerados</dt><dd>{fmtNumber(m.catalog.textsGenerated)}</dd>
                <dt>Catálogo hoje</dt><dd>{m.catalog.byKindStatus.length === 0 ? 'vazio' : m.catalog.byKindStatus.map((c) => `${c.n} ${c.kind === 'course' ? 'curso(s)' : 'eBook(s)'} ${CAT_STATUS[c.status] ?? c.status}`).join(' · ')}</dd>
              </dl>
            </div>
            <div className="card table-wrap">
              <h2>Equipe</h2>
              <table>
                <thead><tr><th>Pessoa</th><th className="num">Ações</th><th className="num">Uso de IA</th><th className="num">Conteúdos</th><th className="num">Aprovações</th></tr></thead>
                <tbody>
                  {m.team.length === 0 && <tr><td colSpan={5} className="empty">Sem atividade no período.</td></tr>}
                  {m.team.map((t) => <tr key={t.user}><td>{t.user}</td><td className="num">{t.actions}</td><td className="num">{t.aiRequests}</td><td className="num">{t.contentsCreated}</td><td className="num">{t.approvals}</td></tr>)}
                </tbody>
              </table>
            </div>
          </div>

          {can('ai.use') && <ExecutiveSummary from={range.from} to={range.to} />}
          <PricesCard editable={can('ai.manage')} onSaved={load} />
        </>
      )}
    </div>
  );
}

function ExecutiveSummary({ from, to }: { from: string; to: string }) {
  const [providers, setProviders] = useState<ProviderInfo[]>([]);
  const [provider, setProvider] = useState('');
  const [text, setText] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    api<{ providers: ProviderInfo[] }>('/ai/providers').then((r) => {
      setProviders(r.providers);
      const conf = r.providers.filter((p) => p.configured);
      setProvider(conf.find((p) => p.id === 'anthropic')?.id ?? conf[0]?.id ?? '');
    }).catch(() => {});
  }, []);
  useEffect(() => { setText(null); }, [from, to]);

  const run = async () => {
    setBusy(true);
    setError(null);
    try {
      setText((await api<{ text: string }>('/reports/summary', { method: 'POST', body: { from, to, provider } })).text);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const html = useMemo(() => (text ? renderMarkdown(text) : ''), [text]);
  return (
    <div className="card">
      <div className="row">
        <h2 style={{ margin: 0 }}>Resumo executivo com IA</h2>
        <span className="spacer" />
        <select value={provider} onChange={(e) => setProvider(e.target.value)} style={{ width: 'auto' }} aria-label="IA">
          {providers.map((p) => <option key={p.id} value={p.id} disabled={!p.configured}>{p.label}{p.configured ? '' : ' (sem chave)'}</option>)}
        </select>
        <button type="button" className="primary" onClick={run} disabled={busy || !provider}>{busy ? 'Escrevendo…' : text ? 'Escrever de novo' : 'Escrever resumo'}</button>
      </div>
      <p className="small text-2" style={{ margin: '8px 0 0' }}>A IA recebe apenas os números deste relatório e é instruída a não inventar dados nem afirmar causas. Confira com os números acima.</p>
      {error && <div className="alert error" style={{ marginTop: 10 }}>{error}</div>}
      {text && (
        <>
          <div className="prose" style={{ minHeight: 0, marginTop: 10 }} dangerouslySetInnerHTML={{ __html: html }} />
          <CopyButton text={text} />
        </>
      )}
    </div>
  );
}

function PricesCard({ editable, onSaved }: { editable: boolean; onSaved: () => void }) {
  const [rows, setRows] = useState<(Price & { inTxt: string; outTxt: string; note: string })[]>([]);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(() => {
    api<{ prices: Price[] }>('/reports/prices').then((r) => setRows(r.prices.map((p) => ({
      ...p, inTxt: p.input_usd_per_mtok === null ? '' : String(p.input_usd_per_mtok).replace('.', ','),
      outTxt: p.output_usd_per_mtok === null ? '' : String(p.output_usd_per_mtok).replace('.', ','), note: p.source_note ?? '',
    })))).catch((e) => setError(e.message));
  }, []);
  useEffect(() => { load(); }, [load]);

  const parse = (s: string) => { const t = s.trim().replace(',', '.'); return t === '' ? null : Number(t); };
  const save = async () => {
    const prices = rows.map((r) => ({ model: r.model, input_usd_per_mtok: parse(r.inTxt), output_usd_per_mtok: parse(r.outTxt), source_note: r.note }));
    const bad = prices.find((p) => (p.input_usd_per_mtok === null) !== (p.output_usd_per_mtok === null) || [p.input_usd_per_mtok, p.output_usd_per_mtok].some((v) => v !== null && (!Number.isFinite(v) || v < 0)));
    if (bad) { setError(`Preço inválido em ${bad.model}: preencha entrada e saída (números ≥ 0) ou deixe os dois vazios.`); return; }
    setBusy(true);
    setError(null);
    setMsg(null);
    try {
      const r = await api<{ changed: string[] }>('/reports/prices', { method: 'PUT', body: { prices } });
      setMsg(r.changed.length ? `Preços atualizados: ${r.changed.join(', ')}.` : 'Nada mudou.');
      load();
      onSaved();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="card table-wrap">
      <h2>Preços dos modelos (para a estimativa de custo)</h2>
      <p className="small text-2" style={{ marginTop: 0 }}>
        Informe o preço em <strong>dólares por 1 milhão de tokens</strong>, como aparece na página de preços ou na fatura de cada fornecedor (OpenAI, Google e Anthropic).
        O sistema não tem preços próprios: sem preço, o modelo fica fora da estimativa. {!editable && 'Só quem gerencia os agentes de IA pode alterar.'}
      </p>
      {error && <div className="alert error small">{error}</div>}
      {msg && <div className="alert success small">{msg}</div>}
      <table>
        <thead><tr><th>Modelo</th><th>IA</th><th className="num">Entrada (US$/1M)</th><th className="num">Saída (US$/1M)</th><th>Origem do preço</th></tr></thead>
        <tbody>
          {rows.length === 0 && <tr><td colSpan={5} className="empty">Nenhum modelo usado ainda.</td></tr>}
          {rows.map((r, i) => (
            <tr key={r.model}>
              <td className="mono small">{r.model}</td>
              <td>{r.provider ? PROVIDER_SHORT[r.provider] ?? r.provider : '—'}</td>
              <td className="num"><input value={r.inTxt} disabled={!editable} inputMode="decimal" style={{ width: 100, textAlign: 'right' }} aria-label={`Preço de entrada de ${r.model}`}
                onChange={(e) => setRows((cur) => cur.map((x, j) => (j === i ? { ...x, inTxt: e.target.value } : x)))} /></td>
              <td className="num"><input value={r.outTxt} disabled={!editable} inputMode="decimal" style={{ width: 100, textAlign: 'right' }} aria-label={`Preço de saída de ${r.model}`}
                onChange={(e) => setRows((cur) => cur.map((x, j) => (j === i ? { ...x, outTxt: e.target.value } : x)))} /></td>
              <td><input value={r.note} disabled={!editable} maxLength={300} placeholder="Ex.: página de preços, nov/2026"
                onChange={(e) => setRows((cur) => cur.map((x, j) => (j === i ? { ...x, note: e.target.value } : x)))} /></td>
            </tr>
          ))}
        </tbody>
      </table>
      {editable && rows.length > 0 && <button type="button" className="primary" onClick={save} disabled={busy} style={{ marginTop: 10 }}>{busy ? 'Salvando…' : 'Salvar preços'}</button>}
    </div>
  );
}
