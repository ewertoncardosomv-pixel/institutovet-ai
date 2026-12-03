import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { api, type AIRequestDetail, type Evidence, type ResearchPlan, type Trend, type TrendReport } from '../lib/api';
import { fmtMs, PROVIDER_SHORT } from '../lib/format';
import { downloadText, renderMarkdown } from '../lib/content';
import { ProviderName } from './ResponseCard';

const EVIDENCE: Record<Evidence, { label: string; cls: string; hint: string }> = {
  forte: { label: 'Evidência forte', cls: 'good', hint: 'Diretrizes, revisões sistemáticas ou vários estudos concordantes.' },
  moderada: { label: 'Evidência moderada', cls: 'neutral', hint: 'Estudo(s) revisado(s) por pares, ainda sem consenso.' },
  fraca: { label: 'Evidência fraca', cls: 'warn', hint: 'Estudo preliminar, relato ou opinião. Trate como hipótese.' },
  sinal_de_mercado: { label: 'Sinal de mercado', cls: 'neutral', hint: 'Notícia, lançamento ou interesse do público — não é evidência clínica.' },
};

const host = (url: string) => { try { return new URL(url).hostname.replace(/^www\./, ''); } catch { return url; } };

/** Acompanha uma pesquisa de tendências. Atualiza sozinha enquanto estiver rodando. */
export function ResearchView({ requestId, initial }: { requestId: string; initial?: AIRequestDetail }) {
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
        if (d.request.status === 'running') timer = setTimeout(load, 3000);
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
  const plan = r.plan && 'researchers' in r.plan ? (r.plan as ResearchPlan) : null;
  const running = r.status === 'running';
  const elapsed = (r.finished_at ? new Date(r.finished_at).getTime() : Date.now()) - new Date(r.created_at).getTime();
  const researched = data.responses.filter((x) => x.role === 'contribution');
  const phaseIndex = r.phase === 'done' ? 2 : r.phase === 'consolidacao' ? 1 : 0;

  const steps = [
    {
      label: 'Pesquisa na internet',
      hint: plan ? plan.researchers.map((p) => {
        const resp = researched.find((x) => x.provider === p);
        const status = !resp ? '…' : resp.error ? '✕' : `✓ ${resp.sources?.length ?? 0} fontes`;
        return `${PROVIDER_SHORT[p] ?? p} ${status}`;
      }).join(' · ') : '',
    },
    { label: 'Consolidação e checagem das fontes', hint: plan ? `${PROVIDER_SHORT[plan.consolidator] ?? plan.consolidator} organiza; o sistema confere cada fonte` : '' },
  ];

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
        <ol className="stepper" style={{ gridTemplateColumns: 'repeat(2, 1fr)' }}>
          {steps.map((s, i) => {
            let state: 'done' | 'active' | 'pending' | 'failed' = i < phaseIndex ? 'done' : i === phaseIndex ? 'active' : 'pending';
            if (r.status === 'completed') state = 'done';
            if (r.status === 'failed' && i === phaseIndex) state = 'failed';
            const mark = { done: '✓', active: '●', pending: String(i + 1), failed: '✕' }[state];
            return (
              <li key={s.label} className={`step ${state}`}>
                <span className="step-mark">{mark}</span>
                <div><div className="step-label">{s.label}</div><div className="step-hint">{s.hint}</div></div>
              </li>
            );
          })}
        </ol>
        {running && <p className="small text-2" style={{ margin: '12px 0 0' }}>Costuma levar de 1 a 4 minutos. Pode sair desta tela: a pesquisa continua e fica guardada em Tendências e no Histórico.</p>}
      </div>

      {r.status === 'failed' && r.error && <div className="alert error"><strong>Motivo:</strong> {r.error}</div>}
      {r.status === 'completed' && r.report && <TrendReportView report={r.report} title={r.title ?? 'Tendências'} markdown={r.final_output} />}

      {researched.length > 0 && (
        <div className="card">
          <h2>Pesquisa de cada IA</h2>
          <p className="small text-2" style={{ marginTop: 0 }}>Texto original de cada IA. Os números entre colchetes apontam para as páginas listadas logo abaixo de cada texto.</p>
          {researched.map((x) => (
            <details key={x.id} className="research-raw">
              <summary>
                <ProviderName id={x.provider} />
                <span className="small text-2">
                  {x.error ? ' — falhou' : ` — ${x.sources?.length ?? 0} páginas · ${x.queries?.length ?? 0} buscas · ${fmtMs(x.latency_ms)}`}
                </span>
              </summary>
              {x.error && <div className="alert error" style={{ marginTop: 10 }}>{x.error}</div>}
              {x.output && <div className="prose" style={{ minHeight: 0 }} dangerouslySetInnerHTML={{ __html: renderMarkdown(x.output) }} />}
              {!!x.sources?.length && (
                <ol className="source-list">
                  {x.sources.map((s) => (
                    <li key={s.url}><a href={s.url} target="_blank" rel="noopener noreferrer">{s.title}</a> <span className="muted small">{host(s.url)}</span></li>
                  ))}
                </ol>
              )}
              {!!x.queries?.length && <p className="small muted">Buscas feitas: {x.queries.map((q) => `“${q}”`).join(', ')}</p>}
            </details>
          ))}
        </div>
      )}
    </div>
  );
}

function TrendReportView({ report, title, markdown }: { report: TrendReport; title: string; markdown: string | null }) {
  const navigate = useNavigate();

  const toArticle = (t: Trend) => {
    navigate('/artigos', {
      state: {
        templateId: 'revisao',
        inputs: {
          tema: (t.ideias.artigo || t.titulo).slice(0, 200),
          foco: [t.descricao, t.por_que_agora && `Por que está em alta: ${t.por_que_agora}`].filter(Boolean).join('\n\n').slice(0, 3000),
          referencias: t.fontes.map((f) => `${f.title}. Disponível em: ${f.url}`).join('\n'),
        },
      },
    });
  };

  return (
    <div className="stack">
      <div className="card final-card">
        <div className="row">
          <h2 style={{ margin: 0 }}>Relatório de tendências</h2>
          <span className="spacer" />
          {markdown && <button type="button" onClick={() => downloadText(`${title.replace(/[^\p{L}\p{N}]+/gu, '-').toLowerCase()}.md`, markdown)}>Baixar (Markdown)</button>}
        </div>
        {report.resumo && <p style={{ marginBottom: 0 }}>{report.resumo}</p>}
        <p className="small text-2" style={{ marginBottom: 0 }}>
          {report.tendencias.length} tendência(s) · {report.fontes.length} página(s) consultada(s).
          Cada link abaixo foi de fato consultado pela busca da IA (o sistema confere isso). <strong>Abra as fontes antes de usar</strong>: a leitura e a interpretação ainda precisam da sua avaliação.
        </p>
      </div>

      {report.avisos.length > 0 && (
        <div className="alert info small">
          <strong>Avisos do sistema</strong>
          <ul style={{ margin: '6px 0 0', paddingLeft: 18 }}>{report.avisos.map((a) => <li key={a}>{a}</li>)}</ul>
        </div>
      )}

      {report.tendencias.map((t, i) => {
        const ev = EVIDENCE[t.evidencia];
        return (
          <div className="card trend-card" key={`${i}-${t.titulo}`}>
            <div className="row" style={{ alignItems: 'flex-start' }}>
              <h3 style={{ margin: 0, flex: 1, minWidth: 220 }}>{i + 1}. {t.titulo}</h3>
              <span className={`badge ${ev.cls}`} title={ev.hint}>{ev.label}</span>
            </div>
            <div className="row small text-2" style={{ margin: '6px 0 10px' }}>
              Encontrada por: {t.encontrada_por.map((p) => <ProviderName key={p} id={p} />)}
            </div>
            {t.descricao && <p style={{ margin: '0 0 8px' }}>{t.descricao}</p>}
            {t.por_que_agora && <p style={{ margin: '0 0 8px' }}><strong>Por que agora:</strong> {t.por_que_agora}</p>}
            <p className="small" style={{ margin: '0 0 10px' }}><strong>Brasil:</strong> {t.relevancia_brasil}</p>

            <div className="grid grid-3 small" style={{ gap: 10, marginBottom: 10 }}>
              <div className="idea"><span className="muted">Artigo</span><br />{t.ideias.artigo || '—'}</div>
              <div className="idea"><span className="muted">Curso / aula</span><br />{t.ideias.curso || '—'}</div>
              <div className="idea"><span className="muted">Post</span><br />{t.ideias.post || '—'}</div>
            </div>

            <div className="small"><strong>Fontes</strong></div>
            <ul className="source-list">
              {t.fontes.map((f) => (
                <li key={f.id}><a href={f.url} target="_blank" rel="noopener noreferrer">{f.title}</a> <span className="muted">{host(f.url)}</span></li>
              ))}
            </ul>
            <div className="row" style={{ marginTop: 10 }}>
              <span className="spacer" />
              <button type="button" className="primary" onClick={() => toArticle(t)}>Produzir artigo sobre isto</button>
            </div>
          </div>
        );
      })}

      {report.lacunas.length > 0 && (
        <div className="card">
          <h2>Sem evidência suficiente</h2>
          <ul className="small" style={{ margin: 0, paddingLeft: 18 }}>{report.lacunas.map((l) => <li key={l}>{l}</li>)}</ul>
        </div>
      )}
    </div>
  );
}
