import { useCallback, useEffect, useState } from 'react';
import { api, type ProviderInfo } from '../lib/api';
import { useAuth } from '../lib/auth';
import { fmtDateTime, fmtMs, PROVIDER_COLOR_VAR } from '../lib/format';

interface TestResult { ok: boolean; model: string; latencyMs: number; error: string | null; sample: string | null }

export function AgentsPage() {
  const { can } = useAuth();
  const [providers, setProviders] = useState<ProviderInfo[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [testing, setTesting] = useState<string | null>(null);
  const [results, setResults] = useState<Record<string, TestResult>>({});
  const [models, setModels] = useState<Record<string, { list?: string[]; error?: string; loading?: boolean }>>({});

  const load = useCallback(() => {
    api<{ providers: ProviderInfo[] }>('/ai/providers').then((r) => setProviders(r.providers)).catch((e) => setError(e.message));
  }, []);
  useEffect(load, [load]);

  const test = async (id: string) => {
    setTesting(id);
    try {
      const r = await api<TestResult>(`/ai/providers/${id}/test`, { method: 'POST' });
      setResults((prev) => ({ ...prev, [id]: r }));
      load();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setTesting(null);
    }
  };

  const listModels = async (id: string) => {
    setModels((m) => ({ ...m, [id]: { loading: true } }));
    try {
      const r = await api<{ models: string[] }>(`/ai/providers/${id}/models`);
      setModels((m) => ({ ...m, [id]: { list: r.models } }));
    } catch (e) {
      setModels((m) => ({ ...m, [id]: { error: (e as Error).message } }));
    }
  };

  return (
    <div className="stack">
      <div className="page-head">
        <div>
          <h1>Agentes de IA</h1>
          <p>Cada IA é testada com uma chamada real à API oficial. O resultado fica registrado.</p>
        </div>
      </div>
      {error && <div className="alert error">{error}</div>}

      <div className="grid grid-3">
        {providers.map((p) => {
          const r = results[p.id];
          const m = models[p.id];
          return (
            <div className="card" key={p.id}>
              <div className="row" style={{ marginBottom: 10 }}>
                <span className="dot" style={{ background: PROVIDER_COLOR_VAR[p.id] }} />
                <strong>{p.label}</strong>
                <span className="spacer" />
                <span className={`badge ${p.configured ? 'good' : 'neutral'}`}>{p.configured ? '● Configurada' : '○ Sem chave'}</span>
              </div>
              <p className="small text-2">Modelo padrão: <span className="mono">{p.defaultModel}</span></p>
              <p className="small text-2">
                Último teste:{' '}
                {p.lastTest ? (
                  <>
                    <span className={`badge ${p.lastTest.ok ? 'good' : 'bad'}`}>{p.lastTest.ok ? '✓ OK' : '✕ Falhou'}</span>{' '}
                    {fmtDateTime(p.lastTest.created_at)} · {fmtMs(p.lastTest.latency_ms)}
                  </>
                ) : 'nunca testada'}
              </p>
              {p.lastTest && !p.lastTest.ok && p.lastTest.error && <div className="alert error small">{p.lastTest.error}</div>}
              {!p.configured && (
                <p className="small muted">Preencha a chave correspondente no arquivo <span className="mono">apps/api/.env</span> e reinicie o backend.</p>
              )}

              {can('ai.manage') && (
                <div className="row" style={{ marginTop: 10 }}>
                  <button className="primary" disabled={!p.configured || testing !== null} onClick={() => test(p.id)}>
                    {testing === p.id ? 'Testando…' : 'Testar conexão'}
                  </button>
                  <button disabled={!p.configured || m?.loading} onClick={() => listModels(p.id)}>
                    {m?.loading ? 'Buscando…' : 'Ver modelos disponíveis'}
                  </button>
                </div>
              )}

              {r?.ok && r.sample !== null && (
                <div className="alert success small" style={{ marginTop: 12 }}>
                  Respondeu em {fmtMs(r.latencyMs)} com o modelo <span className="mono">{r.model}</span>: “{r.sample || '(resposta vazia)'}”
                </div>
              )}
              {m?.error && <div className="alert error small" style={{ marginTop: 12 }}>{m.error}</div>}
              {m?.list && (
                <details style={{ marginTop: 12 }} open>
                  <summary className="small">{m.list.length} modelos liberados para esta chave</summary>
                  <div className="mono" style={{ maxHeight: 200, overflow: 'auto', marginTop: 6 }}>
                    {m.list.map((id) => <div key={id} style={{ fontWeight: id === p.defaultModel ? 700 : 400 }}>{id}{id === p.defaultModel ? '  ← padrão' : ''}</div>)}
                  </div>
                  {!m.list.includes(p.defaultModel) && (
                    <div className="alert error small" style={{ marginTop: 8 }}>
                      O modelo padrão “{p.defaultModel}” não aparece nesta lista. Ajuste o nome no .env.
                    </div>
                  )}
                </details>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}
