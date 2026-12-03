import { Navigate, Route, Routes } from 'react-router-dom';
import type { ReactNode } from 'react';
import { useAuth } from './lib/auth';
import type { Permission } from './lib/api';
import { Layout } from './components/Layout';
import { LoginPage } from './pages/Login';
import { DashboardPage } from './pages/Dashboard';
import { AgentsPage } from './pages/Agents';
import { ConsolePage } from './pages/Console';
import { HistoryPage } from './pages/History';
import { HistoryDetailPage } from './pages/HistoryDetail';
import { UsersPage } from './pages/Users';
import { AuditPage } from './pages/Audit';
import { AccountPage } from './pages/Account';
import { BackupsPage } from './pages/Backups';
import { ContentsPage } from './pages/Contents';
import { ContentEditorPage } from './pages/ContentEditor';
import { ArticlesPage } from './pages/Articles';
import { TrendsPage } from './pages/Trends';
import { CatalogPage } from './pages/Catalog';
import { CatalogItemPage } from './pages/CatalogItem';
import { MarketingPage } from './pages/Marketing';
import { ReportsPage } from './pages/Reports';
import { IntegrationsPage } from './pages/Integrations';
import { SitePage, SiteSnapshotPage } from './pages/Site';
import { CommercialPage } from './pages/Commercial';
import { FunnelPage, LeadPage } from './pages/Funnel';
import { WhatsAppPage } from './pages/WhatsApp';
import { StudioLessonPage, StudioLibraryPage, StudioPage, StudioTeachersPage } from './pages/Studio';
import { ManualPage } from './pages/Manual';
import { StudioOperationsPage } from './pages/StudioOperations';
import { StudioWhiteboardPage } from './pages/Studio';

function Guard({ perm, children }: { perm?: Permission; children: ReactNode }) {
  const { can } = useAuth();
  if (perm && !can(perm)) {
    return <div className="card"><h2>Sem permissão</h2><p className="text-2">Peça a um administrador para liberar este módulo.</p></div>;
  }
  return <>{children}</>;
}

export function App() {
  const { user, loading } = useAuth();
  if (loading) return <div className="login-wrap"><p style={{ color: '#fff' }}>Carregando…</p></div>;
  if (!user) {
    return (
      <Routes>
        <Route path="*" element={<LoginPage />} />
      </Routes>
    );
  }
  return (
    <Layout>
      <Routes>
        <Route path="/" element={<DashboardPage />} />
        <Route path="/agentes" element={<AgentsPage />} />
        <Route path="/console" element={<Guard perm="ai.use"><ConsolePage /></Guard>} />
        <Route path="/historico" element={<HistoryPage />} />
        <Route path="/historico/:id" element={<HistoryDetailPage />} />
        <Route path="/usuarios" element={<Guard perm="users.manage"><UsersPage /></Guard>} />
        <Route path="/auditoria" element={<Guard perm="audit.view"><AuditPage /></Guard>} />
        <Route path="/tendencias" element={<Guard perm="ai.use"><TrendsPage /></Guard>} />
        <Route path="/artigos" element={<ArticlesPage />} />
        <Route path="/catalogo" element={<CatalogPage />} />
        <Route path="/marketing" element={<MarketingPage />} />
        <Route path="/relatorios" element={<Guard perm="reports.view"><ReportsPage /></Guard>} />
        <Route path="/integracoes" element={<Guard perm="integrations.manage"><IntegrationsPage /></Guard>} />
        <Route path="/studio" element={<Guard perm="studio.produce"><StudioPage /></Guard>} />
        <Route path="/studio/aulas/:id" element={<Guard perm="studio.produce"><StudioLessonPage /></Guard>} />
        <Route path="/studio/biblioteca" element={<Guard perm="studio.produce"><StudioLibraryPage /></Guard>} />
        <Route path="/studio/operacoes" element={<Guard perm="studio.produce"><StudioOperationsPage /></Guard>} />
        <Route path="/studio/quadro-branco" element={<Guard perm="studio.produce"><StudioWhiteboardPage /></Guard>} />
        <Route path="/studio/professores" element={<Guard perm="studio.produce"><StudioTeachersPage /></Guard>} />
        <Route path="/whatsapp" element={<Guard perm="whatsapp.view"><WhatsAppPage /></Guard>} />
        <Route path="/whatsapp/:id" element={<Guard perm="whatsapp.view"><WhatsAppPage /></Guard>} />
        <Route path="/funil" element={<Guard perm="leads.view"><FunnelPage /></Guard>} />
        <Route path="/funil/:id" element={<Guard perm="leads.view"><LeadPage /></Guard>} />
        <Route path="/comercial" element={<Guard perm="sales.view"><CommercialPage /></Guard>} />
        <Route path="/site" element={<Guard perm="site.manage"><SitePage /></Guard>} />
        <Route path="/site/:id" element={<Guard perm="site.manage"><SiteSnapshotPage /></Guard>} />
        <Route path="/catalogo/novo/:kind" element={<Guard perm="catalog.edit"><CatalogItemPage /></Guard>} />
        <Route path="/catalogo/:id" element={<CatalogItemPage />} />
        <Route path="/conteudos" element={<ContentsPage />} />
        <Route path="/conteudos/:id" element={<ContentEditorPage />} />
        <Route path="/backups" element={<Guard perm="backup.manage"><BackupsPage /></Guard>} />
        <Route path="/manual" element={<ManualPage />} />
        <Route path="/minha-conta" element={<AccountPage />} />
        <Route path="*" element={<Navigate to="/" replace />} />
      </Routes>
    </Layout>
  );
}
