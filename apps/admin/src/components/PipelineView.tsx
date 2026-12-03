import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { api, type AIRequestDetail } from '../lib/api';
import { fmtMs } from '../lib/format';
import { ProviderName, ResponseCard } from './ResponseCard';

/** Acompanha uma linha de produção (módulo de Artigos). Atualiza sozinha enquanto estiver rodando. */
export function PipelineView({ requestId, initial }: { requestId: string; initial?: AIRequestDetail }) {
  const [data, setData] = useState<AIRequestDetail | null>(initial ?? null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let stop = false;
    let timer: ReturnType<typeof setTimeout>;
    const load = async () => {
      try {
        const d = await api<AIRequestDetail>(`/ai/requests/${requestId}`);
        if (stop) return;
        setData(d);
        setError(null);
        // Continua consultando enquanto roda e, depois de concluir, até o rascunho aparecer.
        if (d.request.status === 'running' || (d.request.status === 'completed' && !d.request.content_id && !d.request.error)) {
          timer = setTimeout(load, 2500);
        }
      } catch (e) {
        if (stop) return;
        setError((e as Error).message);
        timer = setTimeout(load, 5000);
      }
    };
    if (!initial || initial.request.status === 'running') load();
    return () => { stop = true; clearTimeout(timer); };
  }, [requestId, initial]);

  if (!data) return error ? <div className="alert error">{error}</div> : <p className="muted">Iniciando…</p>;
  const r = data.request;
  const steps = r.plan && 'steps' in r.plan ? r.plan.steps : [];
  const running = r.status === 'running';
  const elapsed = (r.finished_at ? new Date(r.finished_at).getTime() : Date.now()) - new Date(r.created_at).getTime();
  const currentIndex = r.phase === 'done' ? steps.length : steps.findIndex((s) => s.key === r.phase);

  return (
    <div className="stack">
      {error && <div className="alert error">{error}</div>}
      <div className="card">
        <div className="row" style={{ marginBottom: 12 }}>
          <h2 style={{ margin: 0 }}>Andamento</h2>
          <span className="spacer" />
          {running && <span className="badge warn">… Em andamento</span>}
          {r.status === 'completed' && <span className="badge good">✓ Concluída</span>}
          {r.status === 'failed' && <span className="badge bad">✕ Falhou</span>}
          <span className="small text-2">{fmtMs(elapsed)}</span>
        </div>
        <ol className="stepper">
          {steps.map((s, i) => {
            let state: 'done' | 'active' | 'pending' | 'failed' = i < currentIndex ? 'done' : i === currentIndex ? 'active' : 'pending';
            if (r.status === 'completed') state = 'done';
            if (r.status === 'failed' && i === currentIndex) state = 'failed';
            const mark = { done: '✓', active: '●', pending: String(i + 1), failed: '✕' }[state];
            return (
              <li key={s.key} className={`step ${state}`}>
                <span className="step-mark">{mark}</span>
                <div>
                  <div className="step-label">{s.label}</div>
                  <div className="step-hint"><ProviderName id={s.provider} /></div>
                </div>
              </li>
            );
          })}
        </ol>
        {running && <p className="small text-2" style={{ margin: '12px 0 0' }}>Pode sair desta tela: a produção continua e o rascunho aparece sozinho na Central de Conteúdo.</p>}
      </div>

      {r.status === 'failed' && r.error && <div className="alert error"><strong>Motivo:</strong> {r.error}</div>}
      {r.status === 'completed' && r.error && <div className="alert error">{r.error}</div>}

      {r.status === 'completed' && (
        <div className="card final-card">
          <div className="row">
            <h2 style={{ margin: 0 }}>Rascunho pronto para revisão</h2>
            <span className="spacer" />
            {r.content_id
              ? <Link className="btn primary" to={`/conteudos/${r.content_id}`} style={{ background: 'var(--accent)', color: '#fff', borderColor: 'var(--accent)' }}>Abrir na Central de Conteúdo</Link>
              : !r.error && <span className="small text-2">Criando o rascunho…</span>}
          </div>
          <p className="small text-2" style={{ margin: '10px 0 0' }}>
            O texto entrou como <strong>rascunho</strong>. Ele só pode ser aprovado depois que cada marcação [FONTE NECESSÁRIA] e [CONFERIR DOSE] for conferida e removida.
          </p>
        </div>
      )}

      {steps.map((s) => {
        const responses = data.responses.filter((x) => x.task?.startsWith(s.label));
        if (responses.length === 0) return null;
        return (
          <div key={s.key} className="stack" style={{ gap: 8 }}>
            <h2 style={{ margin: '8px 0 0' }}>{s.label}</h2>
            {responses.map((x) => <ResponseCard key={x.id} response={x} heading={x.task !== s.label ? x.task ?? undefined : undefined} collapsible={r.status !== 'running'} />)}
          </div>
        );
      })}
    </div>
  );
}
