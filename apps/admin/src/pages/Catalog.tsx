import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { api } from '../lib/api';
import { useAuth } from '../lib/auth';
import { fmtDateTime } from '../lib/format';

export type CatalogKind = 'course' | 'ebook';
export type CatalogStatus = 'draft' | 'active' | 'archived';

interface Row {
  id: string; kind: CatalogKind; status: CatalogStatus; title: string; subtitle: string;
  price_cents: number | null; start_date: string | null; modality: string | null; sales_url: string;
  updated_at: string; contents: number;
}

export const KIND_LABEL: Record<CatalogKind, string> = { course: 'Curso', ebook: 'eBook' };
export const CATALOG_STATUS: Record<CatalogStatus, { label: string; cls: string }> = {
  draft: { label: 'Em preparação', cls: 'neutral' },
  active: { label: 'À venda', cls: 'good' },
  archived: { label: 'Arquivado', cls: 'warn' },
};
const MODALITY: Record<string, string> = { online: 'Online', presencial: 'Presencial', hibrido: 'Híbrido' };

export function fmtBRL(cents: number | null): string {
  if (cents === null) return '—';
  if (cents === 0) return 'Gratuito';
  return new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' }).format(cents / 100);
}
export function fmtDay(iso: string | null): string {
  if (!iso) return '—';
  const [y, m, d] = iso.split('-');
  return `${d}/${m}/${y}`;
}

export function CatalogPage() {
  const { can } = useAuth();
  const [kind, setKind] = useState<'' | CatalogKind>('');
  const [status, setStatus] = useState<'' | CatalogStatus>('');
  const [search, setSearch] = useState('');
  const [items, setItems] = useState<Row[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const qs = new URLSearchParams();
    if (kind) qs.set('kind', kind);
    if (status) qs.set('status', status);
    if (search.trim()) qs.set('search', search.trim());
    const t = setTimeout(() => {
      api<{ items: Row[] }>(`/catalog?${qs}`).then((r) => { setItems(r.items); setError(null); }).catch((e) => setError(e.message));
    }, search ? 250 : 0);
    return () => clearTimeout(t);
  }, [kind, status, search]);

  return (
    <div className="stack">
      <div className="page-head">
        <div>
          <h1>Cursos e eBooks</h1>
          <p>Cadastre os dados reais de cada curso e eBook. A partir deles, as IAs escrevem página de vendas, descrição, e-mail, posts e perguntas frequentes, que vão para aprovação na Central de Conteúdo.</p>
        </div>
        {can('catalog.edit') && (
          <div className="row">
            <Link className="btn primary" to="/catalogo/novo/course">+ Novo curso</Link>
            <Link className="btn primary" to="/catalogo/novo/ebook">+ Novo eBook</Link>
          </div>
        )}
      </div>

      {error && <div className="alert error">{error}</div>}

      <div className="card table-wrap">
        <div className="row" style={{ marginBottom: 12 }}>
          <select value={kind} onChange={(e) => setKind(e.target.value as '' | CatalogKind)} style={{ width: 'auto' }} aria-label="Tipo">
            <option value="">Cursos e eBooks</option>
            <option value="course">Só cursos</option>
            <option value="ebook">Só eBooks</option>
          </select>
          <select value={status} onChange={(e) => setStatus(e.target.value as '' | CatalogStatus)} style={{ width: 'auto' }} aria-label="Situação">
            <option value="">Em preparação e à venda</option>
            <option value="draft">Em preparação</option>
            <option value="active">À venda</option>
            <option value="archived">Arquivados</option>
          </select>
          <input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Buscar por título ou autor" style={{ flex: 1, minWidth: 200 }} />
        </div>
        <table>
          <thead><tr><th>Tipo</th><th>Título</th><th>Situação</th><th>Início / modalidade</th><th className="num">Preço</th><th className="num">Textos</th><th>Atualizado</th></tr></thead>
          <tbody>
            {items === null && <tr><td colSpan={7} className="empty">Carregando…</td></tr>}
            {items?.length === 0 && (
              <tr><td colSpan={7} className="empty">
                Nada cadastrado {kind || status || search ? 'com esses filtros' : 'ainda'}.
                {can('catalog.edit') && !kind && !status && !search && <> Comece por <Link to="/catalogo/novo/course">um curso</Link> ou <Link to="/catalogo/novo/ebook">um eBook</Link>.</>}
              </td></tr>
            )}
            {items?.map((i) => (
              <tr key={i.id}>
                <td className="text-2">{KIND_LABEL[i.kind]}</td>
                <td><Link to={`/catalogo/${i.id}`}><strong>{i.title}</strong></Link>{i.subtitle && <div className="small text-2">{i.subtitle}</div>}</td>
                <td><span className={`badge ${CATALOG_STATUS[i.status].cls}`}>{CATALOG_STATUS[i.status].label}</span></td>
                <td className="small text-2">{i.kind === 'course' ? [fmtDay(i.start_date), i.modality ? MODALITY[i.modality] : ''].filter((x) => x && x !== '—').join(' · ') || '—' : '—'}</td>
                <td className="num">{fmtBRL(i.price_cents)}</td>
                <td className="num">{i.contents}</td>
                <td className="small text-2" style={{ whiteSpace: 'nowrap' }}>{fmtDateTime(i.updated_at)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}
