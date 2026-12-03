import { useCallback, useEffect, useState } from 'react';
import { api } from '../lib/api';
import { fmtDateTime } from '../lib/format';

interface BackupItem {
  id: string; kind: 'auto' | 'manual' | 'pre-restore'; status: 'running' | 'completed' | 'failed' | 'pruned';
  file_name: string | null; size_bytes: string | null; sha256: string | null;
  copy_path: string | null; copy_error: string | null; error: string | null;
  started_at: string; finished_at: string | null; created_by_name: string | null;
}
interface BackupData {
  items: BackupItem[];
  settings: { dir: string; copyDir: string | null; intervalHours: number; keep: number };
  status: { lastSuccessAt: string | null; nextDueAt: string | null; overdue: boolean; toolError: string | null };
}

const KIND = { auto: 'Automático', manual: 'Manual', 'pre-restore': 'Segurança (antes de restaurar)' } as const;
const STATUS = {
  completed: { label: '✓ Concluído', cls: 'good' },
  failed: { label: '✕ Falhou', cls: 'bad' },
  running: { label: '… Em andamento', cls: 'warn' },
  pruned: { label: 'Removido (retenção)', cls: 'neutral' },
} as const;

const fmtSize = (b: string | null) => {
  if (!b) return '—';
  const n = Number(b);
  return n > 1024 * 1024 ? `${(n / 1024 / 1024).toFixed(1).replace('.', ',')} MB` : `${Math.max(1, Math.round(n / 1024))} KB`;
};

function relative(iso: string | null): string {
  if (!iso) return '';
  const h = (Date.now() - new Date(iso).getTime()) / 3600_000;
  if (h < 1) return 'há menos de 1 hora';
  if (h < 48) return `há ${Math.floor(h)} h`;
  return `há ${Math.floor(h / 24)} dias`;
}

export function BackupsPage() {
  const [data, setData] = useState<BackupData | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<{ type: 'success' | 'error'; text: string } | null>(null);

  const load = useCallback(() => {
    api<BackupData>('/backups').then(setData).catch((e) => setError(e.message));
  }, []);
  useEffect(load, [load]);

  const backupNow = async () => {
    setBusy(true);
    setNotice(null);
    try {
      const r = await api<{ backup: BackupItem }>('/backups', { method: 'POST' });
      setNotice({ type: 'success', text: `Backup concluído e verificado: ${r.backup.file_name} (${fmtSize(r.backup.size_bytes)}).` });
    } catch (e) {
      setNotice({ type: 'error', text: `O backup falhou: ${(e as Error).message}` });
    } finally {
      setBusy(false);
      load();
    }
  };

  if (error) return <div className="alert error">{error}</div>;
  if (!data) return <p className="muted">Carregando…</p>;
  const { status: st, settings } = data;

  return (
    <div className="stack">
      <div className="page-head">
        <div>
          <h1>Backups</h1>
          <p>Cópias do banco de dados (usuários, histórico das IAs, auditoria). Cada backup é verificado depois de gerado.</p>
        </div>
        <button className="primary" onClick={backupNow} disabled={busy || !!st.toolError}>{busy ? 'Fazendo backup…' : 'Fazer backup agora'}</button>
      </div>

      {notice && <div className={`alert ${notice.type}`}>{notice.text}</div>}
      {st.toolError && <div className="alert error"><strong>Backup indisponível:</strong> {st.toolError}</div>}
      {!st.toolError && st.overdue && (
        <div className="alert error">
          {st.lastSuccessAt ? `O último backup foi ${relative(st.lastSuccessAt)}.` : 'Ainda não existe nenhum backup.'} Faça um agora.
        </div>
      )}

      <div className="grid grid-4">
        <div className="card">
          <div className="stat-label">Último backup</div>
          <div className="stat-value" style={{ fontSize: '1.35rem' }}>{st.lastSuccessAt ? fmtDateTime(st.lastSuccessAt) : 'Nenhum'}</div>
          <div className="stat-sub">{relative(st.lastSuccessAt)}</div>
        </div>
        <div className="card">
          <div className="stat-label">Próximo automático</div>
          <div className="stat-value" style={{ fontSize: '1.35rem' }}>{st.nextDueAt ? fmtDateTime(st.nextDueAt) : 'Em até 1 minuto'}</div>
          <div className="stat-sub">a cada {settings.intervalHours} h, com o sistema ligado</div>
        </div>
        <div className="card">
          <div className="stat-label">Retenção</div>
          <div className="stat-value" style={{ fontSize: '1.35rem' }}>{settings.keep} automáticos</div>
          <div className="stat-sub">os manuais nunca são apagados</div>
        </div>
        <div className="card">
          <div className="stat-label">Cópia extra</div>
          <div className="stat-value" style={{ fontSize: '1.35rem' }}>{settings.copyDir ? 'Ativada' : 'Desativada'}</div>
          <div className="stat-sub">{settings.copyDir ? settings.copyDir : 'recomendado: uma pasta do Google Drive'}</div>
        </div>
      </div>

      {!settings.copyDir && (
        <div className="alert info">
          Hoje os backups ficam só neste computador: se o disco falhar, eles se perdem junto com o banco.
          Para ter uma cópia fora daqui, informe uma pasta sincronizada (ex.: Google Drive) em <span className="mono">BACKUP_COPY_DIR</span> no arquivo .env.
        </div>
      )}

      <div className="card table-wrap">
        <h2>Histórico de backups</h2>
        <table>
          <thead><tr><th>Data</th><th>Tipo</th><th>Situação</th><th className="num">Tamanho</th><th>Cópia extra</th><th>Arquivo</th></tr></thead>
          <tbody>
            {data.items.length === 0 && <tr><td colSpan={6} className="empty">Nenhum backup ainda.</td></tr>}
            {data.items.map((b) => (
              <tr key={b.id}>
                <td style={{ whiteSpace: 'nowrap' }}>{fmtDateTime(b.finished_at ?? b.started_at)}</td>
                <td>{KIND[b.kind]}{b.created_by_name ? <span className="small text-2"> · {b.created_by_name}</span> : null}</td>
                <td>
                  <span className={`badge ${STATUS[b.status].cls}`}>{STATUS[b.status].label}</span>
                  {b.error && <div className="small" style={{ color: 'var(--critical)', marginTop: 4 }}>{b.error}</div>}
                </td>
                <td className="num">{fmtSize(b.size_bytes)}</td>
                <td>
                  {b.status !== 'completed' ? <span className="muted">—</span>
                    : b.copy_path ? <span className="badge good" title={b.copy_path}>✓ Copiado</span>
                      : b.copy_error ? <span className="badge bad" title={b.copy_error}>✕ Falhou</span>
                        : <span className="muted small">não configurada</span>}
                </td>
                <td className="mono small text-2">{b.file_name ?? '—'}</td>
              </tr>
            ))}
          </tbody>
        </table>
        <p className="small text-2" style={{ marginTop: 12, marginBottom: 0 }}>Pasta: <span className="mono">{settings.dir}</span></p>
      </div>

      <div className="card">
        <h2>Como restaurar um backup</h2>
        <p className="text-2">
          A restauração substitui todo o conteúdo atual do banco, por isso não é feita pelo painel. Com o sistema desligado
          (feche as janelas ou rode <span className="mono">PARAR.bat</span>), dê dois cliques em <span className="mono">RESTAURAR-BACKUP.bat</span> na pasta do projeto.
        </p>
        <p className="text-2" style={{ marginBottom: 0 }}>
          Ele confere a integridade do arquivo, pede confirmação, faz um backup de segurança do estado atual antes de qualquer
          alteração e restaura de uma vez: se algo falhar no meio, o banco continua como estava.
        </p>
      </div>
    </div>
  );
}
