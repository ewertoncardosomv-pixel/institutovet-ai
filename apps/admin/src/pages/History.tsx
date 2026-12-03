import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { api } from '../lib/api';
import { useAuth } from '../lib/auth';
import { fmtDateTime, PROVIDER_COLOR_VAR, PROVIDER_SHORT } from '../lib/format';

interface Item {
  id: string; mode: string; title: string | null; prompt_preview: string; status: string;
  created_at: string; user_name: string | null; providers: string[];
}

const STATUS: Record<string, { label: string; cls: string }> = {
  completed: { label: '✓ Concluída', cls: 'good' },
  failed: { label: '✕ Falhou', cls: 'bad' },
  running: { label: '… Em andamento', cls: 'warn' },
};

export function HistoryPage() {
  const { can } = useAuth();
  const navigate = useNavigate();
  const [page, setPage] = useState(1);
  const [provider, setProvider] = useState('');
  const [data, setData] = useState<{ items: Item[]; total: number; pageSize: number } | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const q = new URLSearchParams({ page: String(page), pageSize: '20' });
    if (provider) q.set('provider', provider);
    api<{ items: Item[]; total: number; pageSize: number }>(`/ai/requests?${q}`).then(setData).catch((e) => setError(e.message));
  }, [page, provider]);

  const pages = data ? Math.max(1, Math.ceil(data.total / data.pageSize)) : 1;

  return (
    <div className="stack">
      <div className="page-head">
        <div>
          <h1>Histórico</h1>
          <p>{can('history.view') ? 'Todas as solicitações feitas no sistema.' : 'Suas solicitações.'}</p>
        </div>
        <div style={{ minWidth: 200 }}>
          <label htmlFor="pf">Filtrar por IA</label>
          <select id="pf" value={provider} onChange={(e) => { setPage(1); setProvider(e.target.value); }}>
            <option value="">Todas</option>
            {Object.entries(PROVIDER_SHORT).map(([id, label]) => <option key={id} value={id}>{label}</option>)}
          </select>
        </div>
      </div>
      {error && <div className="alert error">{error}</div>}
      <div className="card table-wrap">
        <table>
          <thead><tr><th>Data</th><th>Solicitação</th><th>IA</th><th>Usuário</th><th>Situação</th></tr></thead>
          <tbody>
            {data?.items.length === 0 && <tr><td colSpan={5} className="empty">Nenhuma solicitação registrada.</td></tr>}
            {data?.items.map((i) => (
              <tr key={i.id} className="clickable" onClick={() => navigate(`/historico/${i.id}`)}>
                <td className="text-2" style={{ whiteSpace: 'nowrap' }}>{fmtDateTime(i.created_at)}</td>
                <td>
                  {i.mode === 'collaborative' && <span className="badge neutral" style={{ marginRight: 6 }}>Colaborativa</span>}
                  {i.mode === 'pipeline' && <span className="badge neutral" style={{ marginRight: 6 }}>Artigo</span>}
                  {i.mode === 'research' && <span className="badge neutral" style={{ marginRight: 6 }}>Tendências</span>}
                  {i.title && <strong>{i.title}<br /></strong>}<span className="text-2">{i.prompt_preview}</span>
                </td>
                <td>{i.providers.map((p) => (
                  <span key={p} className="row" style={{ gap: 6 }}><span className="dot" style={{ background: PROVIDER_COLOR_VAR[p] }} />{PROVIDER_SHORT[p] ?? p}</span>
                ))}</td>
                <td className="text-2">{i.user_name ?? '—'}</td>
                <td><span className={`badge ${STATUS[i.status]?.cls ?? 'neutral'}`}>{STATUS[i.status]?.label ?? i.status}</span></td>
              </tr>
            ))}
          </tbody>
        </table>
        {data && data.total > data.pageSize && (
          <div className="pager">
            <button disabled={page <= 1} onClick={() => setPage(page - 1)}>Anterior</button>
            <span className="small text-2">Página {page} de {pages}</span>
            <button disabled={page >= pages} onClick={() => setPage(page + 1)}>Próxima</button>
          </div>
        )}
      </div>
    </div>
  );
}
