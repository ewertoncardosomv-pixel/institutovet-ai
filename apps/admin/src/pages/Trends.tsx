import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { Link } from 'react-router-dom';
import { api } from '../lib/api';
import { fmtDateTime } from '../lib/format';
import { ResearchView } from '../components/ResearchView';

interface Options {
  providers: { id: string; label: string; configured: boolean; webSearch: boolean }[];
  audiences: { value: string; label: string }[];
  periods: { value: number; label: string }[];
}
interface Run {
  id: string; title: string; status: 'running' | 'completed' | 'failed'; phase: string | null;
  error: string | null; created_at: string; user_name: string | null; trends: number;
}

const STATUS = {
  running: { label: '… Pesquisando', cls: 'warn' },
  completed: { label: '✓ Concluída', cls: 'good' },
  failed: { label: '✕ Falhou', cls: 'bad' },
} as const;

const AUDIENCE_SHORT: Record<string, string> = { veterinarios: 'Veterinários', tutores: 'Tutores', ambos: 'Veterinários e tutores' };

export function TrendsPage() {
  const [opts, setOpts] = useState<Options | null>(null);
  const [area, setArea] = useState('');
  const [foco, setFoco] = useState('');
  const [publico, setPublico] = useState('veterinarios');
  const [periodo, setPeriodo] = useState(90);
  const [researchers, setResearchers] = useState<string[]>([]);
  const [consolidator, setConsolidator] = useState('');
  const [runs, setRuns] = useState<Run[]>([]);
  const [runId, setRunId] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const loadRuns = useCallback(() => {
    api<{ runs: Run[] }>('/trends/runs').then((r) => setRuns(r.runs)).catch(() => {});
  }, []);

  useEffect(() => {
    api<Options>('/trends/options').then((o) => {
      setOpts(o);
      const usable = o.providers.filter((p) => p.configured && p.webSearch).map((p) => p.id);
      setResearchers(usable);
      const conf = o.providers.filter((p) => p.configured);
      setConsolidator(conf.find((p) => p.id === 'anthropic')?.id ?? conf[0]?.id ?? '');
    }).catch((e) => setError(e.message));
    loadRuns();
  }, [loadRuns]);

  // Atualiza a lista quando a pesquisa aberta terminar.
  useEffect(() => {
    if (!runId) return;
    const t = setInterval(loadRuns, 8000);
    return () => clearInterval(t);
  }, [runId, loadRuns]);

  const usable = opts?.providers.filter((p) => p.webSearch) ?? [];
  const configured = opts?.providers.filter((p) => p.configured) ?? [];

  const toggle = (id: string) => setResearchers((cur) => (cur.includes(id) ? cur.filter((x) => x !== id) : [...cur, id]));

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const r = await api<{ id: string }>('/trends/runs', { method: 'POST', body: { area, foco, publico, periodo, researchers, consolidator } });
      setRunId(r.id);
      loadRuns();
      window.scrollTo({ top: 0, behavior: 'smooth' });
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const open = (id: string) => {
    setRunId(id);
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };

  return (
    <div className="stack">
      <div className="page-head">
        <div>
          <h1>Tendências veterinárias</h1>
          <p>As IAs pesquisam na internet ao mesmo tempo e uma delas consolida o resultado em tendências com fontes, nível de evidência e ideias de artigo, curso e post.</p>
        </div>
      </div>

      <div className="alert info">
        Cada link do relatório vem da <strong>busca oficial de cada IA</strong> (ChatGPT, Gemini e Claude), e não do texto que ela escreve.
        O sistema retira do relatório qualquer tendência sem fonte. Mesmo assim, <strong>abra as fontes antes de usar</strong>: a IA pode interpretar mal uma página.
      </div>
      {error && <div className="alert error">{error}</div>}

      {runId && <ResearchView key={runId} requestId={runId} />}

      <form className="card" onSubmit={submit}>
        <h2>Nova pesquisa</h2>
        <div className="field">
          <label htmlFor="t-area">Área ou tema *</label>
          <input id="t-area" value={area} onChange={(e) => setArea(e.target.value)} maxLength={200} required
            placeholder="Ex.: neurologia de cães e gatos; dermatologia felina; anestesia" />
        </div>
        <div className="field">
          <label htmlFor="t-foco">Foco (opcional)</label>
          <textarea id="t-foco" value={foco} onChange={(e) => setFoco(e.target.value)} maxLength={2000} style={{ minHeight: 70 }}
            placeholder="Ex.: novidades em diagnóstico e tratamento; o que os tutores estão procurando" />
        </div>
        <div className="grid grid-3">
          <div className="field">
            <label htmlFor="t-pub">Público dos conteúdos</label>
            <select id="t-pub" value={publico} onChange={(e) => setPublico(e.target.value)}>
              {opts?.audiences.map((a) => <option key={a.value} value={a.value}>{AUDIENCE_SHORT[a.value] ?? a.label}</option>)}
            </select>
          </div>
          <div className="field">
            <label htmlFor="t-per">Período</label>
            <select id="t-per" value={periodo} onChange={(e) => setPeriodo(Number(e.target.value))}>
              {opts?.periods.map((p) => <option key={p.value} value={p.value}>{p.label[0]!.toUpperCase() + p.label.slice(1)}</option>)}
            </select>
          </div>
          <div className="field">
            <label htmlFor="t-cons">Quem consolida</label>
            <select id="t-cons" value={consolidator} onChange={(e) => setConsolidator(e.target.value)}>
              {opts?.providers.map((p) => <option key={p.id} value={p.id} disabled={!p.configured}>{p.label}{p.configured ? '' : ' (sem chave)'}</option>)}
            </select>
          </div>
        </div>
        <div className="field">
          <label>Quem pesquisa na internet</label>
          <div className="check-row">
            {usable.map((p) => (
              <label key={p.id}>
                <input type="checkbox" checked={researchers.includes(p.id)} disabled={!p.configured} onChange={() => toggle(p.id)} />
                {p.label}{p.configured ? '' : ' (sem chave)'}
              </label>
            ))}
          </div>
          <div className="small muted" style={{ marginTop: 4 }}>
            Mais IAs = mais fontes e mais checagem cruzada (uma tendência achada por duas IAs é mais confiável), mas maior custo. Cada IA faz até 6 buscas.
          </div>
        </div>
        {configured.length === 0 && opts && <div className="alert error">Nenhuma IA configurada. Veja em <Link to="/agentes">Agentes de IA</Link>.</div>}
        <button className="primary" type="submit" disabled={busy || researchers.length === 0 || !consolidator}>{busy ? 'Iniciando…' : 'Pesquisar tendências'}</button>
      </form>

      <div className="card table-wrap">
        <h2>Pesquisas recentes</h2>
        <table>
          <thead><tr><th>Data</th><th>Tema</th><th>Situação</th><th className="num">Tendências</th><th></th></tr></thead>
          <tbody>
            {runs.length === 0 && <tr><td colSpan={5} className="empty">Nenhuma pesquisa ainda.</td></tr>}
            {runs.map((r) => (
              <tr key={r.id}>
                <td className="text-2 small" style={{ whiteSpace: 'nowrap' }}>{fmtDateTime(r.created_at)}</td>
                <td>{r.title.replace(/^Tendências: /, '')}{r.user_name ? <span className="small text-2"> · {r.user_name}</span> : null}</td>
                <td><span className={`badge ${STATUS[r.status].cls}`}>{STATUS[r.status].label}</span></td>
                <td className="num">{r.status === 'completed' ? r.trends : '—'}</td>
                <td className="small" style={{ whiteSpace: 'nowrap' }}>
                  <button type="button" className="link" onClick={() => open(r.id)}>Abrir</button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}
