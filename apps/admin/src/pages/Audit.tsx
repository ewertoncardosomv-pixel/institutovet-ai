import { Fragment, useEffect, useState } from 'react';
import { api } from '../lib/api';
import { ACTION_LABELS, actionLabel, fmtDateTime } from '../lib/format';

interface Item {
  id: number; action: string; entity: string | null; entity_id: string | null;
  details: Record<string, unknown>; ip: string | null; created_at: string; user_name: string | null; user_email: string | null;
}

export function AuditPage() {
  const [page, setPage] = useState(1);
  const [action, setAction] = useState('');
  const [data, setData] = useState<{ items: Item[]; total: number; pageSize: number } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [open, setOpen] = useState<number | null>(null);

  useEffect(() => {
    const q = new URLSearchParams({ page: String(page), pageSize: '50' });
    if (action) q.set('action', action);
    api<{ items: Item[]; total: number; pageSize: number }>(`/audit?${q}`).then(setData).catch((e) => setError(e.message));
  }, [page, action]);

  const pages = data ? Math.max(1, Math.ceil(data.total / data.pageSize)) : 1;

  return (
    <div className="stack">
      <div className="page-head">
        <div>
          <h1>Auditoria</h1>
          <p>Registro de todas as ações e alterações. Não pode ser editado pelo painel.</p>
        </div>
        <div style={{ minWidth: 240 }}>
          <label htmlFor="af">Tipo de ação</label>
          <select id="af" value={action} onChange={(e) => { setPage(1); setAction(e.target.value); }}>
            <option value="">Todas</option>
            <option value="auth.">Acesso (login/logout)</option>
            <option value="user.">Usuários</option>
            <option value="ai.">IAs</option>
            {Object.entries(ACTION_LABELS).map(([k, v]) => <option key={k} value={k}>— {v}</option>)}
          </select>
        </div>
      </div>
      {error && <div className="alert error">{error}</div>}
      <div className="card table-wrap">
        <table>
          <thead><tr><th>Data</th><th>Ação</th><th>Quem</th><th>IP</th><th></th></tr></thead>
          <tbody>
            {data?.items.length === 0 && <tr><td colSpan={5} className="empty">Nenhum registro.</td></tr>}
            {data?.items.map((i) => (
              <Fragment key={i.id}>
                <tr>
                  <td className="text-2" style={{ whiteSpace: 'nowrap' }}>{fmtDateTime(i.created_at)}</td>
                  <td>{actionLabel(i.action)}</td>
                  <td className="text-2">{i.user_name ?? (i.action === 'auth.login_failed' ? String(i.details.email ?? '—') : 'Sistema')}</td>
                  <td className="mono muted">{i.ip ?? '—'}</td>
                  <td>{Object.keys(i.details).length > 0 && (
                    <button className="small" onClick={() => setOpen(open === i.id ? null : i.id)}>{open === i.id ? 'Ocultar' : 'Detalhes'}</button>
                  )}</td>
                </tr>
                {open === i.id && (
                  <tr><td colSpan={5}><pre className="output mono" style={{ margin: 0 }}>{JSON.stringify(i.details, null, 2)}</pre></td></tr>
                )}
              </Fragment>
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
