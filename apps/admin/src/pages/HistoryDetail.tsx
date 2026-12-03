import { useEffect, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { api, type AIRequestDetail } from '../lib/api';
import { fmtDateTime } from '../lib/format';
import { ResponseCard } from '../components/ResponseCard';
import { CollaborationView } from '../components/CollaborationView';
import { PipelineView } from '../components/PipelineView';
import { ResearchView } from '../components/ResearchView';

export function HistoryDetailPage() {
  const { id } = useParams();
  const [data, setData] = useState<AIRequestDetail | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    api<AIRequestDetail>(`/ai/requests/${id}`).then(setData).catch((e) => setError(e.message));
  }, [id]);

  if (error) return <div className="alert error">{error}</div>;
  if (!data) return <p className="muted">Carregando…</p>;
  const r = data.request;

  return (
    <div className="stack">
      <p className="small"><Link to="/historico">← Voltar ao histórico</Link></p>
      <div className="page-head">
        <div>
          <h1>{r.title || 'Solicitação'}</h1>
          <p>{fmtDateTime(r.created_at)} · {r.user_name ?? '—'} · {r.mode === 'single' ? 'Uma IA' : r.mode === 'pipeline' ? 'Produção de artigo' : r.mode === 'research' ? 'Pesquisa de tendências' : 'Colaborativa'}</p>
        </div>
      </div>
      {r.system_prompt && (
        <div className="card"><h2>Instruções de papel</h2><div className="output">{r.system_prompt}</div></div>
      )}
      <div className="card"><h2>Solicitação</h2><div className="output">{r.prompt}</div></div>
      {r.mode === 'research'
        ? <ResearchView requestId={r.id} initial={data} />
        : r.mode === 'pipeline'
        ? <PipelineView requestId={r.id} initial={data} />
        : r.mode === 'collaborative'
        ? <CollaborationView requestId={r.id} initial={data} />
        : data.responses.map((x) => <ResponseCard key={x.id} response={x} requestId={r.id} />)}
    </div>
  );
}
