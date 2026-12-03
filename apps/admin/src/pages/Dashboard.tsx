import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { api } from '../lib/api';
import { useAuth } from '../lib/auth';
import { actionLabel, fmtDateTime, fmtMs, fmtNumber, PROVIDER_COLOR_VAR, PROVIDER_SHORT } from '../lib/format';
import { LineChart } from '../components/LineChart';

interface Summary {
  totals: { requests: number; last30Days: number; failedLast30Days: number };
  providers: { id: string; label: string; configured: boolean; responses30d: number; errors30d: number; avgLatencyMs: number | null; tokens30d: number }[];
  daily: { days: string[]; series: { provider: string; values: number[] }[] };
  recentActivity: { action: string; created_at: string; user_name: string | null }[];
}

export function DashboardPage() {
  const { can } = useAuth();
  const [data, setData] = useState<Summary | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [backup, setBackup] = useState<{ overdue: boolean; toolError: string | null; lastSuccessAt: string | null } | null>(null);

  useEffect(() => {
    api<Summary>('/dashboard/summary').then(setData).catch((e) => setError(e.message));
  }, []);
  const canBackup = can('backup.manage');
  const canApprove = can('content.approve');
  const [pending, setPending] = useState<number | null>(null);
  useEffect(() => {
    if (canApprove) api<{ counts: { in_review: number } }>('/content?status=in_review').then((r) => setPending(r.counts.in_review)).catch(() => {});
  }, [canApprove]);
  useEffect(() => {
    if (canBackup) api<{ status: { overdue: boolean; toolError: string | null; lastSuccessAt: string | null } }>('/backups').then((r) => setBackup(r.status)).catch(() => {});
  }, [canBackup]);

  if (error) return <div className="alert error">{error}</div>;
  if (!data) return <p className="muted">Carregando indicadores…</p>;

  const configured = data.providers.filter((p) => p.configured).length;
  const tokens = data.providers.reduce((a, p) => a + p.tokens30d, 0);

  return (
    <div className="stack">
      <div className="page-head">
        <div>
          <h1>Painel</h1>
          <p>Indicadores calculados a partir do uso real registrado no sistema.</p>
        </div>
      </div>

      {backup && (backup.toolError || backup.overdue) && (
        <div className="alert error">
          {backup.toolError ? 'O backup automático não está funcionando.' : backup.lastSuccessAt ? 'O backup do banco está atrasado.' : 'Ainda não existe nenhum backup do banco.'}{' '}
          Veja em <Link to="/backups">Backups</Link>.
        </div>
      )}

      {pending !== null && pending > 0 && (
        <div className="alert info">
          {pending === 1 ? '1 conteúdo aguarda' : `${pending} conteúdos aguardam`} sua aprovação. <Link to="/conteudos?status=in_review">Revisar agora</Link>
        </div>
      )}

      {configured < data.providers.length && (
        <div className="alert info">
          {configured === 0 ? 'Nenhuma IA está configurada ainda.' : `${configured} de ${data.providers.length} IAs configuradas.`}{' '}
          As chaves de API ficam no arquivo <span className="mono">.env</span> do backend. Depois de preenchê-las, use <Link to="/agentes">Agentes de IA</Link> para testar cada conexão.
        </div>
      )}

      <div className="grid grid-4">
        <div className="card"><div className="stat-label">Solicitações (30 dias)</div><div className="stat-value">{fmtNumber(data.totals.last30Days)}</div><div className="stat-sub">{fmtNumber(data.totals.requests)} desde o início</div></div>
        <div className="card"><div className="stat-label">Falhas (30 dias)</div><div className="stat-value">{fmtNumber(data.totals.failedLast30Days)}</div><div className="stat-sub">solicitações que não obtiveram resposta</div></div>
        <div className="card"><div className="stat-label">Tokens consumidos (30 dias)</div><div className="stat-value">{fmtNumber(tokens)}</div><div className="stat-sub">entrada + saída, somando as IAs</div></div>
        <div className="card"><div className="stat-label">IAs configuradas</div><div className="stat-value">{configured}/{data.providers.length}</div><div className="stat-sub">com chave no backend</div></div>
      </div>

      <div className="card">
        <h2>Chamadas por IA — últimos 14 dias</h2>
        <p className="small text-2">Cada chamada conta uma vez, tenha a IA respondido ou dado erro.</p>
        <LineChart
          days={data.daily.days}
          series={data.daily.series.map((s) => ({
            key: s.provider, label: PROVIDER_SHORT[s.provider] ?? s.provider,
            color: PROVIDER_COLOR_VAR[s.provider] ?? 'var(--muted)', values: s.values,
          }))}
        />
      </div>

      <div className="grid grid-3">
        {data.providers.map((p) => (
          <div className="card" key={p.id}>
            <div className="row" style={{ marginBottom: 8 }}>
              <span className="dot" style={{ background: PROVIDER_COLOR_VAR[p.id] }} />
              <strong>{p.label}</strong>
              <span className="spacer" />
              <span className={`badge ${p.configured ? 'good' : 'neutral'}`}>{p.configured ? '● Configurada' : '○ Sem chave'}</span>
            </div>
            <table>
              <tbody>
                <tr><td className="text-2">Chamadas (30 dias)</td><td className="num">{fmtNumber(p.responses30d)}</td></tr>
                <tr><td className="text-2">Erros (30 dias)</td><td className="num">{fmtNumber(p.errors30d)}</td></tr>
                <tr><td className="text-2">Tempo médio de resposta</td><td className="num">{fmtMs(p.avgLatencyMs)}</td></tr>
                <tr><td className="text-2">Tokens (30 dias)</td><td className="num">{fmtNumber(p.tokens30d)}</td></tr>
              </tbody>
            </table>
          </div>
        ))}
      </div>

      <div className="card">
        <h2>Atividade recente</h2>
        {data.recentActivity.length === 0 ? <p className="muted">Nenhuma atividade registrada.</p> : (
          <table>
            <tbody>
              {data.recentActivity.map((a, i) => (
                <tr key={i}><td>{actionLabel(a.action)}</td><td className="text-2">{a.user_name ?? 'Sistema'}</td><td className="num text-2">{fmtDateTime(a.created_at)}</td></tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
    </div>
  );
}
