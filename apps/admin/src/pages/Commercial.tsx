import { useCallback, useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { api, type ProviderInfo } from '../lib/api';
import { useAuth } from '../lib/auth';
import { fmtDateTime, fmtNumber } from '../lib/format';
import { downloadText, renderMarkdown } from '../lib/content';

interface Headline {
  paid: number; revenue: number; avgTicket: number | null; hotmartFees: number; refunded: number; refundRate: number | null;
  pending: number; lost: number; buyers: number; returningBuyers: number; subscriptionPayments: number;
}
interface Metrics {
  period: { from: string; to: string }; hasData: boolean; currency: string;
  otherCurrencies: { currency: string; paid: number; revenue: number }[];
  headline: Headline;
  byStatus: { status: string; n: number }[];
  byProduct: { productId: number | null; name: string; catalogItemId: string | null; catalogTitle: string | null; paid: number; revenue: number; refunded: number; refundRate: number | null }[];
  byMonth: { month: string; paid: number; revenue: number }[];
  byPayment: { paymentType: string; paid: number; revenue: number; avgInstallments: number | null }[];
  bySource: { source: string; paid: number; revenue: number }[];
}
interface Import {
  id: string; date_from: string; date_to: string; status: 'running' | 'completed' | 'failed'; fetched: number; inserted: number; updated: number;
  requests: number; error: string | null; started_at: string; finished_at: string | null; created_by_name?: string | null;
}
interface Overview { configured: boolean; metrics: Metrics; previous: { period: { from: string; to: string }; currency: string; headline: Headline }; imports: Import[] }
interface CatalogOption { id: string; title: string; kind: 'course' | 'ebook' }

const STATUS: Record<string, string> = {
  APPROVED: 'Aprovada', COMPLETE: 'Completa (garantia encerrada)', REFUNDED: 'Reembolsada', PARTIALLY_REFUNDED: 'Reembolso parcial',
  CHARGEBACK: 'Chargeback', CANCELLED: 'Cancelada', PROTESTED: 'Reclamada', BLOCKED: 'Bloqueada', WAITING_PAYMENT: 'Aguardando pagamento',
  PRINTED_BILLET: 'Boleto impresso', PROCESSING_TRANSACTION: 'Em processamento', UNDER_ANALISYS: 'Em análise', PRE_ORDER: 'Pré-venda',
  OVERDUE: 'Vencida', EXPIRED: 'Expirada', NO_FUNDS: 'Sem saldo', STARTED: 'Iniciada (não concluída)',
};
const PAYMENT: Record<string, string> = {
  CREDIT_CARD: 'Cartão de crédito', BILLET: 'Boleto', PIX: 'Pix', PAYPAL: 'PayPal', GOOGLE_PAY: 'Google Pay', HOTCARD: 'Hotcard',
  HYBRID: 'Pagamento combinado', DIRECT_DEBIT: 'Débito', DIRECT_BANK_BILLET: 'Boleto bancário', MANUAL_TRANSFER: 'Transferência', FINANCED_BILLET: 'Boleto parcelado', FINANCED_INSTALLMENT: 'Parcelado',
};
const IMPORT_STATUS = { running: { label: 'Importando…', cls: 'warn' }, completed: { label: 'Concluída', cls: 'good' }, failed: { label: 'Falhou', cls: 'bad' } };

const iso = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
const fmtDate = (s: string) => { const [y, m, d] = s.slice(0, 10).split('-'); return `${d}/${m}/${y}`; };
const MONTHS = ['jan', 'fev', 'mar', 'abr', 'mai', 'jun', 'jul', 'ago', 'set', 'out', 'nov', 'dez'];
const fmtMonth = (ym: string) => { const [y, m] = ym.split('-'); return `${MONTHS[Number(m) - 1]}/${y!.slice(2)}`; };

function presets() {
  const t = new Date();
  return [
    { label: 'Este mês', from: iso(new Date(t.getFullYear(), t.getMonth(), 1)), to: iso(t) },
    { label: 'Últimos 90 dias', from: iso(new Date(t.getFullYear(), t.getMonth(), t.getDate() - 89)), to: iso(t) },
    { label: 'Este ano', from: iso(new Date(t.getFullYear(), 0, 1)), to: iso(t) },
    { label: 'Últimos 12 meses', from: iso(new Date(t.getFullYear() - 1, t.getMonth(), t.getDate() + 1)), to: iso(t) },
  ];
}

function MonthBars({ data, money }: { data: { month: string; paid: number; revenue: number }[]; money: (v: number) => string }) {
  const [hover, setHover] = useState<number | null>(null);
  if (!data.length) return <p className="muted small">Sem vendas pagas no período.</p>;
  const W = 760; const H = 220; const pad = { top: 14, bottom: 26, left: 8, right: 8 };
  const max = Math.max(...data.map((d) => d.revenue), 1);
  const slot = (W - pad.left - pad.right) / data.length;
  const bw = Math.min(48, slot * 0.6);
  const ih = H - pad.top - pad.bottom;
  const every = Math.max(1, Math.ceil(data.length / 12));
  return (
    <div style={{ position: 'relative' }}>
      <svg viewBox={`0 0 ${W} ${H}`} width="100%" role="img" aria-label="Faturamento por mês">
        <line x1={pad.left} x2={W - pad.right} y1={pad.top + ih} y2={pad.top + ih} stroke="var(--axis)" />
        {data.map((d, i) => {
          const h = (d.revenue / max) * ih;
          const x = pad.left + i * slot + (slot - bw) / 2;
          const y = pad.top + ih - h;
          return (
            <g key={d.month} onMouseEnter={() => setHover(i)} onMouseLeave={() => setHover(null)}>
              <rect x={pad.left + i * slot} y={pad.top} width={slot} height={ih} fill="transparent" />
              <path d={h < 4 ? `M${x},${y}h${bw}v${h}h${-bw}z` : `M${x},${y + 4}a4,4 0 0 1 4,-4h${bw - 8}a4,4 0 0 1 4,4v${h - 4}h${-bw}z`}
                fill="var(--series-1)" opacity={hover === null || hover === i ? 1 : 0.55} />
              {i % every === 0 && <text x={x + bw / 2} y={H - 8} textAnchor="middle" fontSize="11" fill="var(--text-2)">{fmtMonth(d.month)}</text>}
            </g>
          );
        })}
      </svg>
      {hover !== null && (
        <div className="chart-tip" style={{ left: `${((pad.left + hover * slot + slot / 2) / W) * 100}%` }}>
          <strong>{fmtMonth(data[hover]!.month)}</strong><br />{money(data[hover]!.revenue)} · {data[hover]!.paid} venda(s)
        </div>
      )}
    </div>
  );
}

export function CommercialPage() {
  const { can } = useAuth();
  const ps = presets();
  const [range, setRange] = useState({ from: ps[3]!.from, to: ps[3]!.to });
  const [data, setData] = useState<Overview | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [imp, setImp] = useState({ from: ps[3]!.from, to: ps[3]!.to });
  const [busy, setBusy] = useState(false);
  const [catalog, setCatalog] = useState<CatalogOption[]>([]);
  const [providers, setProviders] = useState<ProviderInfo[]>([]);
  const [provider, setProvider] = useState('');
  const [summary, setSummary] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      setData(await api<Overview>(`/sales/overview?from=${range.from}&to=${range.to}`));
      setError(null);
    } catch (e) {
      setError((e as Error).message);
    }
  }, [range]);
  useEffect(() => { load(); }, [load]);
  useEffect(() => { setSummary(null); }, [range]);
  useEffect(() => {
    if (can('catalog.edit')) api<{ items: CatalogOption[] }>('/catalog').then((r) => setCatalog(r.items)).catch(() => {});
    if (can('ai.use')) api<{ providers: ProviderInfo[] }>('/ai/providers').then((r) => {
      setProviders(r.providers);
      const conf = r.providers.filter((p) => p.configured);
      setProvider(conf.find((p) => p.id === 'anthropic')?.id ?? conf[0]?.id ?? '');
    }).catch(() => {});
  }, [can]);

  // Enquanto houver importação em andamento, atualiza a cada 3 s.
  const runningImport = data?.imports.find((i) => i.status === 'running');
  useEffect(() => {
    if (!runningImport) return;
    const t = setTimeout(load, 3000);
    return () => clearTimeout(t);
  }, [runningImport, data, load]);

  const m = data?.metrics;
  const h = m?.headline;
  const prev = data?.previous;
  const money = useMemo(() => {
    const cur = m?.currency || 'BRL';
    let f: Intl.NumberFormat;
    try { f = new Intl.NumberFormat('pt-BR', { style: 'currency', currency: cur }); } catch { f = new Intl.NumberFormat('pt-BR', { minimumFractionDigits: 2 }); }
    return (v: number | null) => (v === null ? '—' : f.format(v));
  }, [m?.currency]);

  const startImport = async () => {
    setBusy(true);
    setError(null);
    try {
      await api('/sales/import', { method: 'POST', body: imp });
      await load();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  const link = async (productId: number, catalogItemId: string) => {
    try {
      await api(`/sales/products/${productId}/catalog`, { method: 'PUT', body: { catalogItemId: catalogItemId || null } });
      await load();
    } catch (e) {
      setError((e as Error).message);
    }
  };
  const askSummary = async () => {
    setBusy(true);
    setError(null);
    try {
      const r = await api<{ text: string }>('/sales/summary', { method: 'POST', body: { ...range, provider } });
      setSummary(r.text);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  const exportCsv = () => {
    if (!m) return;
    const rows = [['Produto', 'ID Hotmart', 'Curso/eBook do catálogo', 'Vendas pagas', `Faturamento (${m.currency})`, 'Reembolsos', 'Taxa de reembolso (%)']];
    for (const p of m.byProduct) rows.push([p.name, String(p.productId ?? ''), p.catalogTitle ?? '', String(p.paid), p.revenue.toFixed(2).replace('.', ','), String(p.refunded), p.refundRate === null ? '' : String(p.refundRate).replace('.', ',')]);
    const csv = rows.map((r) => r.map((c) => `"${c.replace(/"/g, '""')}"`).join(';')).join('\r\n');
    downloadText(`vendas-por-produto-${range.from}-a-${range.to}.csv`, `﻿${csv}`, 'text/csv;charset=utf-8');
  };

  const delta = (now: number | null, before: number | null, fmt: (v: number) => string, invert = false) => {
    if (now === null || before === null || prev?.currency !== m?.currency) return <span className="stat-sub">sem comparação</span>;
    if (now === before) return <span className="stat-sub">igual ao período anterior</span>;
    const up = now > before;
    return <span className="stat-sub" style={{ color: (invert ? !up : up) ? 'var(--good)' : 'var(--text-2)' }}>{up ? '▲' : '▼'} período anterior: {fmt(before)}</span>;
  };

  return (
    <div className="stack">
      <div className="page-head">
        <div>
          <h1>Inteligência comercial</h1>
          <p>Vendas de cursos e eBooks importadas da Hotmart. Todos os números vêm das vendas importadas; nada é estimado. Os valores são brutos (preço pago pelo comprador) e não descontam comissões de afiliados ou coprodutores.</p>
        </div>
      </div>
      {error && <div className="alert error">{error}</div>}

      {data && !data.configured && (
        <div className="alert info">A Hotmart ainda não está configurada no .env. Veja o passo a passo em <Link to="/integracoes">Integrações</Link>.</div>
      )}

      {can('sales.import') && data?.configured && (
        <div className="card">
          <h2>Importar vendas da Hotmart</h2>
          <p className="small text-2" style={{ marginTop: 0 }}>Lê o histórico oficial da Hotmart (todos os status: aprovadas, reembolsadas, pendentes, canceladas…). Importar de novo o mesmo período só atualiza o que mudou. Nome, e-mail e documentos dos compradores <strong>não</strong> são guardados; o sistema guarda só um código anônimo para saber quem volta a comprar.</p>
          <div className="row">
            <label className="row small" style={{ margin: 0 }}>De <input type="date" value={imp.from} onChange={(e) => setImp({ ...imp, from: e.target.value })} style={{ width: 'auto' }} /></label>
            <label className="row small" style={{ margin: 0 }}>até <input type="date" value={imp.to} onChange={(e) => setImp({ ...imp, to: e.target.value })} style={{ width: 'auto' }} /></label>
            <button type="button" className="primary" onClick={startImport} disabled={busy || !!runningImport}>{runningImport ? 'Importando…' : 'Importar este período'}</button>
            <span className="small text-2">até 3 anos por vez</span>
          </div>
          {data.imports.length > 0 && (
            <div className="table-wrap" style={{ marginTop: 10 }}>
              <table>
                <thead><tr><th>Quando</th><th>Período</th><th>Situação</th><th className="num">Lidas</th><th className="num">Novas</th><th className="num">Atualizadas</th></tr></thead>
                <tbody>
                  {data.imports.slice(0, 5).map((i) => (
                    <tr key={i.id}>
                      <td className="small">{fmtDateTime(i.started_at)}{i.created_by_name ? ` · ${i.created_by_name}` : ''}</td>
                      <td className="small">{fmtDate(i.date_from)} a {fmtDate(i.date_to)}</td>
                      <td className="small"><span className={`badge ${IMPORT_STATUS[i.status].cls}`}>{IMPORT_STATUS[i.status].label}</span>{i.error && <div className="small text-2">{i.error}</div>}</td>
                      <td className="num">{i.fetched}</td><td className="num">{i.inserted}</td><td className="num">{i.updated}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}

      <div className="card">
        <div className="row">
          {ps.map((p) => (
            <button key={p.label} type="button" className={range.from === p.from && range.to === p.to ? 'primary' : ''} onClick={() => setRange({ from: p.from, to: p.to })}>{p.label}</button>
          ))}
          <span className="spacer" />
          <label className="row small" style={{ margin: 0 }}>De <input type="date" value={range.from} onChange={(e) => e.target.value && setRange({ ...range, from: e.target.value })} style={{ width: 'auto' }} /></label>
          <label className="row small" style={{ margin: 0 }}>até <input type="date" value={range.to} onChange={(e) => e.target.value && setRange({ ...range, to: e.target.value })} style={{ width: 'auto' }} /></label>
        </div>
      </div>

      {m && !m.hasData && (
        <div className="alert info">Ainda não há vendas importadas. {can('sales.import') ? 'Escolha um período acima e clique em "Importar este período".' : 'Peça a quem tem permissão para importar as vendas da Hotmart.'}</div>
      )}

      {m && h && m.hasData && (
        <>
          {m.headline.paid === 0 && m.byStatus.length === 0 && <div className="alert info small">Nenhuma venda neste período. Se você esperava vendas aqui, confira se o período já foi importado.</div>}
          <div className="grid grid-4">
            <div className="card"><div className="stat-label">Faturamento bruto</div><div className="stat-value">{money(h.revenue)}</div>{delta(h.revenue, prev?.headline.revenue ?? null, (v) => money(v))}</div>
            <div className="card"><div className="stat-label">Vendas pagas</div><div className="stat-value">{fmtNumber(h.paid)}</div>{delta(h.paid, prev?.headline.paid ?? null, (v) => fmtNumber(v))}</div>
            <div className="card"><div className="stat-label">Ticket médio</div><div className="stat-value">{money(h.avgTicket)}</div>{delta(h.avgTicket, prev?.headline.avgTicket ?? null, (v) => money(v))}</div>
            <div className="card"><div className="stat-label">Taxa de reembolso</div><div className="stat-value">{h.refundRate === null ? '—' : `${fmtNumber(h.refundRate)}%`}</div><span className="stat-sub">{h.refunded} reembolso(s)/chargeback(s)</span></div>
          </div>
          <div className="grid grid-4">
            <div className="card"><div className="stat-label">Compradores</div><div className="stat-value">{fmtNumber(h.buyers)}</div><span className="stat-sub">{h.returningBuyers} já tinham comprado antes</span></div>
            <div className="card"><div className="stat-label">Taxas da Hotmart</div><div className="stat-value">{money(h.hotmartFees)}</div><span className="stat-sub">sobre as vendas pagas</span></div>
            <div className="card"><div className="stat-label">Pendentes</div><div className="stat-value">{fmtNumber(h.pending)}</div><span className="stat-sub">boleto, Pix ou análise em aberto</span></div>
            <div className="card"><div className="stat-label">Não concluídas</div><div className="stat-value">{fmtNumber(h.lost)}</div><span className="stat-sub">canceladas, expiradas, recusadas</span></div>
          </div>
          {m.otherCurrencies.length > 0 && (
            <div className="alert info small">Também houve vendas em outra moeda, fora dos totais acima: {m.otherCurrencies.map((c) => `${c.currency}: ${c.paid} venda(s), ${fmtNumber(c.revenue)}`).join(' · ')}.</div>
          )}

          <div className="card">
            <h2>Faturamento por mês</h2>
            <MonthBars data={m.byMonth} money={(v) => money(v)} />
          </div>

          <div className="card table-wrap">
            <div className="row" style={{ marginBottom: 8 }}>
              <h2 style={{ margin: 0 }}>Por produto</h2>
              <span className="spacer" />
              <button type="button" onClick={exportCsv} disabled={!m.byProduct.length}>Baixar CSV</button>
            </div>
            <table>
              <thead><tr><th>Produto na Hotmart</th><th>Curso/eBook do catálogo</th><th className="num">Vendas</th><th className="num">Faturamento</th><th className="num">Reembolsos</th></tr></thead>
              <tbody>
                {m.byProduct.length === 0 && <tr><td colSpan={5} className="empty">Sem vendas no período.</td></tr>}
                {m.byProduct.map((p) => (
                  <tr key={String(p.productId)}>
                    <td>{p.name}<div className="small text-2">ID {p.productId ?? '—'}</div></td>
                    <td className="small">
                      {can('catalog.edit') && p.productId !== null ? (
                        <select value={p.catalogItemId ?? ''} onChange={(e) => link(p.productId!, e.target.value)} aria-label={`Curso ou eBook de ${p.name}`}>
                          <option value="">— não ligado —</option>
                          {catalog.map((c) => <option key={c.id} value={c.id}>{c.kind === 'course' ? 'Curso' : 'eBook'}: {c.title}</option>)}
                        </select>
                      ) : p.catalogItemId ? <Link to={`/catalogo/${p.catalogItemId}`}>{p.catalogTitle}</Link> : '—'}
                    </td>
                    <td className="num">{p.paid}</td>
                    <td className="num">{money(p.revenue)}</td>
                    <td className="num">{p.refunded}{p.refundRate !== null && p.refunded > 0 ? ` (${fmtNumber(p.refundRate)}%)` : ''}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          <div className="grid grid-2">
            <div className="card table-wrap">
              <h2>De onde vieram as vendas</h2>
              <p className="small text-2" style={{ marginTop: 0 }}>Origem informada no link de compra (parâmetro "sck" ou "src" da Hotmart).</p>
              <table>
                <thead><tr><th>Origem</th><th className="num">Vendas</th><th className="num">Faturamento</th></tr></thead>
                <tbody>
                  {m.bySource.length === 0 && <tr><td colSpan={3} className="empty">—</td></tr>}
                  {m.bySource.map((s) => <tr key={s.source}><td className="small">{s.source}</td><td className="num">{s.paid}</td><td className="num">{money(s.revenue)}</td></tr>)}
                </tbody>
              </table>
            </div>
            <div className="card table-wrap">
              <h2>Formas de pagamento</h2>
              <table>
                <thead><tr><th>Forma</th><th className="num">Vendas</th><th className="num">Faturamento</th><th className="num">Parcelas (média)</th></tr></thead>
                <tbody>
                  {m.byPayment.length === 0 && <tr><td colSpan={4} className="empty">—</td></tr>}
                  {m.byPayment.map((p) => <tr key={p.paymentType}><td className="small">{PAYMENT[p.paymentType] ?? p.paymentType}</td><td className="num">{p.paid}</td><td className="num">{money(p.revenue)}</td><td className="num">{fmtNumber(p.avgInstallments)}</td></tr>)}
                </tbody>
              </table>
            </div>
          </div>

          <div className="card table-wrap">
            <h2>Todas as transações do período, por status</h2>
            <table>
              <thead><tr><th>Status na Hotmart</th><th className="num">Transações</th></tr></thead>
              <tbody>
                {m.byStatus.length === 0 && <tr><td colSpan={2} className="empty">—</td></tr>}
                {m.byStatus.map((s) => <tr key={s.status}><td className="small">{STATUS[s.status] ?? s.status}</td><td className="num">{s.n}</td></tr>)}
              </tbody>
            </table>
          </div>

          {can('ai.use') && (
            <div className="card">
              <div className="row" style={{ marginBottom: 8 }}>
                <h2 style={{ margin: 0 }}>Análise comercial com IA</h2>
                <span className="spacer" />
                <select value={provider} onChange={(e) => setProvider(e.target.value)} style={{ width: 'auto' }} aria-label="IA">
                  {providers.map((p) => <option key={p.id} value={p.id} disabled={!p.configured}>{p.label}{p.configured ? '' : ' (sem chave)'}</option>)}
                </select>
                <button type="button" className="primary" onClick={askSummary} disabled={busy || !provider}>{busy ? 'Analisando…' : 'Pedir análise'}</button>
              </div>
              <p className="small text-2" style={{ marginTop: 0 }}>A IA recebe só os números desta tela (sem dados de compradores) e fica registrada no Histórico.</p>
              {summary && <div className="prose" style={{ minHeight: 0 }} dangerouslySetInnerHTML={{ __html: renderMarkdown(summary) }} />}
            </div>
          )}
        </>
      )}
    </div>
  );
}
