import { NavLink } from 'react-router-dom';
import type { ReactNode } from 'react';
import { useAuth } from '../lib/auth';

export function Layout({ children }: { children: ReactNode }) {
  const { user, logout, can } = useAuth();
  return (
    <div className="shell">
      <aside className="sidebar">
        <div className="brand">INSTITUTOVET AI<small>Central de inteligência</small></div>
        <nav className="nav">
          <NavLink to="/" end>Painel</NavLink>
          <NavLink to="/agentes">Agentes de IA</NavLink>
          {can('ai.use') && <NavLink to="/console">Console</NavLink>}
          <NavLink to="/historico">Histórico</NavLink>
          {can('ai.use') && <NavLink to="/tendencias">Tendências</NavLink>}
          {can('ai.use') && can('content.edit') && <NavLink to="/artigos">Artigos</NavLink>}
          {(can('content.edit') || can('content.approve')) && <NavLink to="/conteudos">Conteúdos</NavLink>}
          <NavLink to="/catalogo">Cursos e eBooks</NavLink>
          <NavLink to="/marketing">Marketing</NavLink>
          {can('reports.view') && <NavLink to="/relatorios">Relatórios</NavLink>}
          {can('studio.produce') && <><NavLink to="/studio">AI Studio</NavLink><NavLink to="/studio/biblioteca">Biblioteca de vídeos</NavLink><NavLink to="/studio/operacoes">Custos e armazenamento</NavLink><NavLink to="/studio/quadro-branco">Desenhos científicos</NavLink></>}
          {can('whatsapp.view') && <NavLink to="/whatsapp">WhatsApp</NavLink>}
          {can('leads.view') && <NavLink to="/funil">Funil de matrículas</NavLink>}
          {can('sales.view') && <NavLink to="/comercial">Inteligência comercial</NavLink>}
          {can('site.manage') && <NavLink to="/site">Site e SEO</NavLink>}
          {can('integrations.manage') && <NavLink to="/integracoes">Integrações</NavLink>}
          {can('users.manage') && <NavLink to="/usuarios">Usuários</NavLink>}
          {can('audit.view') && <NavLink to="/auditoria">Auditoria</NavLink>}
          {can('backup.manage') && <NavLink to="/backups">Backups</NavLink>}
          <NavLink to="/manual">Manual de operação</NavLink>
        </nav>
        <div className="sidebar-footer">
          <div style={{ color: '#fff', fontWeight: 600 }}>{user?.name}</div>
          <div className="small">{user?.isSuperadmin ? 'Superadministrador' : 'Usuário'}</div>
          <div className="row" style={{ marginTop: 8 }}>
            <NavLink to="/minha-conta" style={{ color: 'var(--sidebar-text)' }} className="small">Minha conta</NavLink>
            <button className="link small" style={{ color: 'var(--sidebar-text)', marginTop: 0 }} onClick={logout}>Sair</button>
          </div>
        </div>
      </aside>
      <main className="main">{children}</main>
    </div>
  );
}
