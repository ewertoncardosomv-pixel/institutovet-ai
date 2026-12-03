import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import { api, type ProviderInfo } from '../lib/api';
import { fmtDateTime } from '../lib/format';
import { PipelineView } from '../components/PipelineView';

interface Field {
  key: string; label: string; kind: 'text' | 'textarea' | 'select'; required?: boolean;
  help?: string; placeholder?: string; options?: { value: string; label: string }[]; maxLength?: number;
}
interface Template {
  id: string; name: string; description: string; fields: Field[];
  steps: { key: string; label: string }[]; defaults: Record<string, string>;
}
interface Run {
  id: string; title: string; template: string; status: 'running' | 'completed' | 'failed'; phase: string | null;
  error: string | null; created_at: string; user_name: string | null; content_id: string | null;
}

const STATUS = {
  running: { label: '… Produzindo', cls: 'warn' },
  completed: { label: '✓ Concluída', cls: 'good' },
  failed: { label: '✕ Falhou', cls: 'bad' },
} as const;

export function ArticlesPage() {
  const [templates, setTemplates] = useState<Template[]>([]);
  const [providers, setProviders] = useState<ProviderInfo[]>([]);
  const [selected, setSelected] = useState<Template | null>(null);
  const [inputs, setInputs] = useState<Record<string, string>>({});
  const [assignment, setAssignment] = useState<Record<string, string>>({});
  const [runs, setRuns] = useState<Run[]>([]);
  const [runId, setRunId] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Vindo do módulo de Tendências: já abre o roteiro com tema, foco e referências preenchidos.
  const location = useLocation();
  const navigate = useNavigate();
  const prefill = location.state as { templateId?: string; inputs?: Record<string, string> } | null;
  const [prefilled, setPrefilled] = useState(false);

  const loadRuns = useCallback(() => {
    api<{ runs: Run[] }>('/articles/runs').then((r) => setRuns(r.runs)).catch(() => {});
  }, []);

  useEffect(() => {
    api<{ templates: Template[] }>('/articles/templates').then((r) => setTemplates(r.templates)).catch((e) => setError(e.message));
    api<{ providers: ProviderInfo[] }>('/ai/providers').then((r) => setProviders(r.providers)).catch(() => {});
    loadRuns();
  }, [loadRuns]);

  const configured = providers.filter((p) => p.configured);

  const choose = (t: Template) => {
    setSelected(t);
    setPrefilled(false);
    setRunId(null);
    setError(null);
    const first: Record<string, string> = {};
    for (const f of t.fields) if (f.kind === 'select' && f.options?.length) first[f.key] = f.options[f.key === 'tamanho' ? Math.min(1, f.options.length - 1) : 0]!.value;
    setInputs(first);
    const a: Record<string, string> = {};
    for (const s of t.steps) {
      const def = t.defaults[s.key];
      a[s.key] = configured.some((p) => p.id === def) ? def! : configured[0]?.id ?? '';
    }
    setAssignment(a);
  };

  useEffect(() => {
    if (!prefill?.templateId || templates.length === 0 || providers.length === 0) return;
    const t = templates.find((x) => x.id === prefill.templateId);
    if (t) {
      choose(t);
      setInputs((cur) => ({ ...cur, ...prefill.inputs }));
      setPrefilled(true);
    }
    // Limpa o estado da navegação para não preencher de novo ao voltar a esta tela.
    navigate('/artigos', { replace: true, state: null });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [templates, providers]);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!selected) return;
    setBusy(true);
    setError(null);
    try {
      const r = await api<{ id: string }>('/articles/runs', { method: 'POST', body: { templateId: selected.id, inputs, assignment } });
      setRunId(r.id);
      loadRuns();
      window.scrollTo({ top: 0, behavior: 'smooth' });
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="stack">
      <div className="page-head">
        <div>
          <h1>Artigos</h1>
          <p>Produção em etapas: pesquisa → redação → revisão crítica → versão final. O resultado vira rascunho na Central de Conteúdo, para sua aprovação.</p>
        </div>
      </div>

      <div className="alert info">
        As IAs <strong>não podem inventar referências</strong>: só citam o que você informar. Tudo que precisar de fonte sai marcado
        como <strong>[FONTE NECESSÁRIA]</strong>, e toda dose como <strong>[CONFERIR DOSE]</strong>. O artigo só pode ser aprovado depois que cada marcação for conferida e removida.
      </div>
      {configured.length === 0 && providers.length > 0 && <div className="alert error">Nenhuma IA configurada. Veja em <Link to="/agentes">Agentes de IA</Link>.</div>}
      {error && <div className="alert error">{error}</div>}

      {runId && <PipelineView key={runId} requestId={runId} />}

      <div className="grid grid-4">
        {templates.map((t) => (
          <button key={t.id} type="button" className={`template-card ${selected?.id === t.id ? 'on' : ''}`} onClick={() => choose(t)}>
            <strong>{t.name}</strong>
            <span className="small text-2">{t.description}</span>
          </button>
        ))}
      </div>

      {selected && (
        <form className="card" onSubmit={submit}>
          <h2>{selected.name}</h2>
          {prefilled && (
            <div className="alert info small">
              Preenchido a partir de uma tendência. As páginas da internet foram colocadas em “Referências”: <strong>confira cada uma</strong> e, se possível,
              troque pelas referências científicas originais (artigo, diretriz) antes de produzir.
            </div>
          )}
          {selected.id === 'caso' && (
            <div className="alert info small">Não coloque nome do animal, do tutor nem dados que identifiquem pessoas. Use só o que aconteceu no caso: a IA é orientada a não acrescentar nada.</div>
          )}
          {selected.fields.map((f) => (
            <div className="field" key={f.key}>
              <label htmlFor={`f-${f.key}`}>{f.label}{f.required ? ' *' : ''}</label>
              {f.kind === 'textarea' ? (
                <textarea id={`f-${f.key}`} value={inputs[f.key] ?? ''} placeholder={f.placeholder} maxLength={f.maxLength}
                  style={{ minHeight: f.key === 'texto' ? 200 : 90 }} onChange={(e) => setInputs({ ...inputs, [f.key]: e.target.value })} required={f.required} />
              ) : f.kind === 'select' ? (
                <select id={`f-${f.key}`} value={inputs[f.key] ?? ''} onChange={(e) => setInputs({ ...inputs, [f.key]: e.target.value })}>
                  {f.options?.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
                </select>
              ) : (
                <input id={`f-${f.key}`} value={inputs[f.key] ?? ''} placeholder={f.placeholder} maxLength={f.maxLength}
                  onChange={(e) => setInputs({ ...inputs, [f.key]: e.target.value })} required={f.required} />
              )}
              {f.help && <div className="small muted" style={{ marginTop: 4 }}>{f.help}</div>}
            </div>
          ))}

          <h3 style={{ fontSize: '1rem', margin: '18px 0 8px' }}>Qual IA faz cada etapa</h3>
          <div className="grid grid-4">
            {selected.steps.map((s) => (
              <div className="field" key={s.key}>
                <label>{s.label}</label>
                <select value={assignment[s.key] ?? ''} onChange={(e) => setAssignment({ ...assignment, [s.key]: e.target.value })}>
                  {providers.map((p) => <option key={p.id} value={p.id} disabled={!p.configured}>{p.label}{p.configured ? '' : ' (sem chave)'}</option>)}
                </select>
              </div>
            ))}
          </div>
          <p className="small muted">Se a IA de uma etapa falhar, outra configurada assume automaticamente. Usar IAs diferentes na redação e na revisão deixa a revisão mais independente.</p>
          <button className="primary" type="submit" disabled={busy || configured.length === 0}>{busy ? 'Iniciando…' : 'Produzir artigo'}</button>
        </form>
      )}

      <div className="card table-wrap">
        <h2>Produções recentes</h2>
        <table>
          <thead><tr><th>Data</th><th>Título</th><th>Situação</th><th></th></tr></thead>
          <tbody>
            {runs.length === 0 && <tr><td colSpan={4} className="empty">Nenhum artigo produzido ainda.</td></tr>}
            {runs.map((r) => (
              <tr key={r.id}>
                <td className="text-2 small" style={{ whiteSpace: 'nowrap' }}>{fmtDateTime(r.created_at)}</td>
                <td>{r.title}{r.user_name ? <span className="small text-2"> · {r.user_name}</span> : null}</td>
                <td><span className={`badge ${STATUS[r.status].cls}`}>{STATUS[r.status].label}</span></td>
                <td className="small" style={{ whiteSpace: 'nowrap' }}>
                  <Link to={`/historico/${r.id}`}>Etapas</Link>
                  {r.content_id && <> · <Link to={`/conteudos/${r.content_id}`}>Rascunho</Link></>}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}
