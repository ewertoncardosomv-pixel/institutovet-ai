import { useEffect, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { api } from '../lib/api';
import { useAuth } from '../lib/auth';
import { fmtDateTime } from '../lib/format';
import { STATUS_INFO, TYPE_LABEL, type ContentStatus, type ContentType } from '../lib/content';

interface Row {
  id: string; type: ContentType; status: ContentStatus; title: string; slug: string; focus_keyword: string;
  version: number; updated_at: string; updated_by_name: string | null; body_chars: number; published_url: string | null;
}

const TABS: { key: ContentStatus | ''; label: string }[] = [
  { key: '', label: 'Todos' },
  { key: 'in_review', label: 'Aguardando aprovação' },
  { key: 'draft', label: 'Rascunhos' },
  { key: 'approved', label: 'Aprovados' },
  { key: 'published', label: 'Publicados' },
  { key: 'rejected', label: 'Recusados' },
];

export function ContentsPage() {
  const { can } = useAuth();
  const navigate = useNavigate();
  const [params, setParams] = useSearchParams();
  const status = (params.get('status') ?? '') as ContentStatus | '';
  const [q, setQ] = useState('');
  const [data, setData] = useState<{ items: Row[]; counts: Record<ContentStatus, number> } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);

  useEffect(() => {
    const qs = new URLSearchParams();
    if (status) qs.set('status', status);
    if (q.trim()) qs.set('q', q.trim());
    const t = setTimeout(() => {
      api<{ items: Row[]; counts: Record<ContentStatus, number> }>(`/content?${qs}`).then(setData).catch((e) => setError(e.message));
    }, q ? 250 : 0);
    return () => clearTimeout(t);
  }, [status, q]);

  const create = async () => {
    setCreating(true);
    try {
      const r = await api<{ item: { id: string } }>('/content', { method: 'POST', body: { type: 'article', title: 'Novo conteúdo', body: '' } });
      navigate(`/conteudos/${r.item.id}`);
    } catch (e) {
      setError((e as Error).message);
      setCreating(false);
    }
  };

  const total = data ? Object.values(data.counts).reduce((a, b) => a + b, 0) : 0;

  return (
    <div className="stack">
      <div className="page-head">
        <div>
          <h1>Conteúdos</h1>
          <p>Artigos, páginas de cursos e eBooks e posts: do rascunho à aprovação. Nada sai sem ser aprovado.</p>
        </div>
        {can('content.edit') && <button className="primary" onClick={create} disabled={creating}>{creating ? 'Criando…' : 'Novo conteúdo'}</button>}
      </div>
      {error && <div className="alert error">{error}</div>}

      <div className="row">
        <div className="segmented" style={{ marginBottom: 0 }}>
          {TABS.map((t) => (
            <button key={t.key} className={status === t.key ? 'on' : ''} onClick={() => setParams(t.key ? { status: t.key } : {})}>
              {t.label}{data ? ` (${t.key ? data.counts[t.key] : total})` : ''}
            </button>
          ))}
        </div>
        <span className="spacer" />
        <input style={{ maxWidth: 260 }} placeholder="Buscar por título ou palavra-chave" value={q} onChange={(e) => setQ(e.target.value)} />
      </div>

      <div className="card table-wrap">
        <table>
          <thead><tr><th>Título</th><th>Tipo</th><th>Situação</th><th>Palavra-chave</th><th>Atualizado</th></tr></thead>
          <tbody>
            {data?.items.length === 0 && (
              <tr><td colSpan={5} className="empty">
                {total === 0 ? 'Nenhum conteúdo ainda. Crie um novo ou transforme uma resposta das IAs em conteúdo (botão "Criar conteúdo" no Console e no Histórico).' : 'Nada nesta situação.'}
              </td></tr>
            )}
            {data?.items.map((i) => (
              <tr key={i.id} className="clickable" onClick={() => navigate(`/conteudos/${i.id}`)}>
                <td><strong>{i.title}</strong><div className="small muted mono">/{i.slug}</div></td>
                <td className="text-2">{TYPE_LABEL[i.type]}</td>
                <td><span className={`badge ${STATUS_INFO[i.status].cls}`}>{STATUS_INFO[i.status].label}</span></td>
                <td className="text-2">{i.focus_keyword || <span className="muted">—</span>}</td>
                <td className="text-2 small" style={{ whiteSpace: 'nowrap' }}>{fmtDateTime(i.updated_at)}<div>{i.updated_by_name ?? ''} · v{i.version}</div></td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}
