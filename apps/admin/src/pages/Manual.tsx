import { useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { useAuth } from '../lib/auth';
import { MANUAL, MANUAL_GROUPS, type ManualSection } from '../lib/manual';

const norm = (s: string) => s.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();

function haystack(s: ManualSection): string {
  return norm([s.title, s.summary, ...(s.use ?? []), ...s.steps, ...(s.tips ?? []), ...(s.cautions ?? [])].join(' '));
}

function go(id: string) {
  document.getElementById(`manual-${id}`)?.scrollIntoView({ behavior: 'smooth', block: 'start' });
}

export function ManualPage() {
  const { can } = useAuth();
  const [q, setQ] = useState('');

  const list = useMemo(() => {
    const n = norm(q.trim());
    return n ? MANUAL.filter((s) => haystack(s).includes(n)) : MANUAL;
  }, [q]);

  return (
    <div className="stack">
      <div className="page-head manual-head">
        <div>
          <h1>Manual de operação</h1>
          <p>Como usar cada aba do sistema e tirar o máximo de cada função. Comece por "Como o sistema funciona" e pelas receitas.</p>
        </div>
        <button onClick={() => window.print()}>Imprimir / salvar em PDF</button>
      </div>

      <div className="card manual-search">
        <input
          type="search"
          value={q}
          onChange={(e) => setQ(e.target.value)}
          placeholder="Buscar no manual (ex.: aprovar, Buffer, backup, WhatsApp, dose)"
          aria-label="Buscar no manual"
        />
        <span className="small text-2">{list.length} de {MANUAL.length} seções</span>
      </div>

      <div className="manual-layout">
        <nav className="card manual-toc" aria-label="Índice do manual">
          {MANUAL_GROUPS.map((g) => {
            const items = list.filter((s) => s.group === g);
            if (!items.length) return null;
            return (
              <div key={g} className="manual-toc-group">
                <div className="manual-toc-title">{g}</div>
                {items.map((s) => (
                  <a key={s.id} href={`#manual-${s.id}`} onClick={(e) => { e.preventDefault(); go(s.id); }}>{s.title}</a>
                ))}
              </div>
            );
          })}
        </nav>

        <div className="stack">
          {list.length === 0 && <div className="card empty">Nada encontrado para "{q}". Tente outra palavra.</div>}
          {MANUAL_GROUPS.map((g) => {
            const items = list.filter((s) => s.group === g);
            if (!items.length) return null;
            return (
              <section key={g} className="stack">
                <h2 className="manual-group">{g}</h2>
                {items.map((s) => {
                  const allowed = !s.perm || can(s.perm);
                  return (
                    <article key={s.id} id={`manual-${s.id}`} className="card manual-section">
                      <div className="row" style={{ justifyContent: 'space-between', alignItems: 'flex-start' }}>
                        <h3>{s.title}</h3>
                        {s.route && (
                          allowed
                            ? <Link to={s.route} className="manual-open">Abrir esta aba →</Link>
                            : <span className="badge" title="Peça a um administrador para liberar">Sem permissão no seu usuário</span>
                        )}
                      </div>
                      <p className="manual-summary">{s.summary}</p>
                      {s.use && (
                        <>
                          <h4>Quando usar</h4>
                          <ul>{s.use.map((t) => <li key={t}>{t}</li>)}</ul>
                        </>
                      )}
                      <h4>Passo a passo</h4>
                      <ol>{s.steps.map((t) => <li key={t}>{t}</li>)}</ol>
                      {s.tips && (
                        <div className="manual-box manual-tips">
                          <strong>Dicas</strong>
                          <ul>{s.tips.map((t) => <li key={t}>{t}</li>)}</ul>
                        </div>
                      )}
                      {s.cautions && (
                        <div className="manual-box manual-cautions">
                          <strong>Cuidados</strong>
                          <ul>{s.cautions.map((t) => <li key={t}>{t}</li>)}</ul>
                        </div>
                      )}
                    </article>
                  );
                })}
              </section>
            );
          })}
        </div>
      </div>
    </div>
  );
}
