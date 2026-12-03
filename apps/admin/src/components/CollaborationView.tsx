import { useEffect, useState } from 'react';
import { api, type AIRequestDetail } from '../lib/api';
import { fmtMs } from '../lib/format';
import { CopyButton, ProviderName, ResponseCard } from './ResponseCard';
import { CreateContentButton } from './CreateContentButton';

const STEPS = [
  { key: 'planning', label: 'Planejamento', hint: 'O diretor escolhe quem participa e divide as tarefas' },
  { key: 'executing', label: 'Execução', hint: 'Cada IA faz a sua parte, ao mesmo tempo' },
  { key: 'reviewing', label: 'Revisão cruzada', hint: 'Cada IA avalia o trabalho das outras' },
  { key: 'consolidating', label: 'Consolidação', hint: 'O diretor junta tudo e recomenda' },
] as const;

/** Acompanha uma tarefa colaborativa. Enquanto estiver rodando, atualiza sozinha a cada 2,5 s. */
export function CollaborationView({ requestId, initial }: { requestId: string; initial?: AIRequestDetail }) {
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
        if (d.request.status === 'running') timer = setTimeout(load, 2500);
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
  const plan = r.plan && 'assignments' in r.plan ? r.plan : null;
  const byRole = (role: string) => data.responses.filter((x) => x.role === role);
  const contributions = byRole('contribution');
  const reviews = byRole('review');
  const finals = byRole('final');
  const planResp = byRole('plan')[0];
  const running = r.status === 'running';
  const elapsed = (r.finished_at ? new Date(r.finished_at).getTime() : Date.now()) - new Date(r.created_at).getTime();

  const currentIndex = r.phase === 'done' ? STEPS.length : STEPS.findIndex((s) => s.key === r.phase);
  const reviewSkipped = !running && reviews.length === 0 && contributions.filter((c) => !c.error).length < 2;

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
          {STEPS.map((s, i) => {
            let state: 'done' | 'active' | 'pending' | 'skipped' | 'failed' = i < currentIndex ? 'done' : i === currentIndex ? 'active' : 'pending';
            if (s.key === 'reviewing' && reviewSkipped) state = 'skipped';
            if (r.status === 'failed' && i === currentIndex) state = 'failed';
            if (r.status === 'completed') state = s.key === 'reviewing' && reviewSkipped ? 'skipped' : 'done';
            const mark = { done: '✓', active: '●', pending: String(i + 1), skipped: '–', failed: '✕' }[state];
            return (
              <li key={s.key} className={`step ${state}`}>
                <span className="step-mark">{mark}</span>
                <div>
                  <div className="step-label">{s.label}</div>
                  <div className="step-hint">{state === 'skipped' ? 'Não houve: só uma IA concluiu a tarefa' : s.hint}</div>
                </div>
              </li>
            );
          })}
        </ol>
        {r.director && <p className="small text-2" style={{ marginTop: 12, marginBottom: 0 }}>Agente diretor: <ProviderName id={r.director} /></p>}
      </div>

      {r.status === 'failed' && r.error && <div className="alert error"><strong>Motivo:</strong> {r.error}</div>}

      {r.final_output && (
        <div className="card final-card">
          <div className="row" style={{ marginBottom: 10 }}>
            <h2 style={{ margin: 0 }}>Resultado final e recomendação</h2>
            <span className="spacer" />
            {finals.find((f) => !f.error) && <span className="small text-2">consolidado por <ProviderName id={finals.find((f) => !f.error)!.provider} /></span>}
            <CopyButton text={r.final_output} />
            <CreateContentButton requestId={r.id} label="Criar conteúdo com o resultado" />
          </div>
          <div className="output">{r.final_output}</div>
          <p className="small muted" style={{ marginTop: 10, marginBottom: 0 }}>
            Conteúdo gerado por IA. Confira fatos, doses e referências antes de publicar ou usar em decisões clínicas.
          </p>
        </div>
      )}

      {plan && (
        <div className="card">
          <h2>Plano do diretor</h2>
          {plan.source === 'fallback' && (
            <div className="alert info small">O diretor não devolveu um plano válido, então todas as IAs disponíveis receberam o pedido completo.</div>
          )}
          <table>
            <thead><tr><th>IA</th><th>Tarefa atribuída</th></tr></thead>
            <tbody>
              {plan.assignments.map((a, i) => (
                <tr key={i}><td style={{ whiteSpace: 'nowrap' }}><ProviderName id={a.provider} /></td><td>{a.task}</td></tr>
              ))}
            </tbody>
          </table>
          <p className="small text-2" style={{ marginTop: 10, marginBottom: 0 }}><strong>Critérios da revisão:</strong> {plan.criteria}</p>
        </div>
      )}

      {contributions.length > 0 && (
        <>
          <h2 style={{ margin: '8px 0 0' }}>Contribuições</h2>
          {contributions.map((c) => <ResponseCard key={c.id} response={c} collapsible={!!r.final_output} requestId={r.id} />)}
        </>
      )}

      {reviews.length > 0 && (
        <>
          <h2 style={{ margin: '8px 0 0' }}>Revisão cruzada</h2>
          {reviews.map((c) => <ResponseCard key={c.id} response={c} heading={c.task ?? undefined} collapsible />)}
        </>
      )}

      {(planResp || finals.some((f) => f.error)) && (
        <details className="card">
          <summary className="small text-2">Detalhes técnicos (resposta bruta do planejamento e tentativas de consolidação)</summary>
          <div className="stack" style={{ marginTop: 12 }}>
            {planResp && <ResponseCard response={planResp} heading="planejamento" />}
            {finals.filter((f) => f.error).map((f) => <ResponseCard key={f.id} response={f} heading="consolidação" />)}
          </div>
        </details>
      )}
    </div>
  );
}
