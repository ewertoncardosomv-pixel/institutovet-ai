import { useEffect, useState, type FormEvent } from 'react';
import { Link } from 'react-router-dom';
import { api, type AIRequestDetail, type ProviderInfo } from '../lib/api';
import { ResponseCard } from '../components/ResponseCard';
import { CollaborationView } from '../components/CollaborationView';

type Mode = 'single' | 'collaborative';

// Ordem de preferência para sugerir a IA diretora (o administrador pode trocar).
const DIRECTOR_PREFERENCE = ['anthropic', 'openai', 'gemini'];

export function ConsolePage() {
  const [providers, setProviders] = useState<ProviderInfo[]>([]);
  const [mode, setMode] = useState<Mode>('single');
  const [provider, setProvider] = useState('');
  const [director, setDirector] = useState('');
  const [chooseParticipants, setChooseParticipants] = useState(false);
  const [participants, setParticipants] = useState<string[]>([]);
  const [title, setTitle] = useState('');
  const [system, setSystem] = useState('');
  const [prompt, setPrompt] = useState('');
  const [model, setModel] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [single, setSingle] = useState<AIRequestDetail | null>(null);
  const [collabId, setCollabId] = useState<string | null>(null);

  useEffect(() => {
    api<{ providers: ProviderInfo[] }>('/ai/providers').then((r) => {
      setProviders(r.providers);
      const configured = r.providers.filter((p) => p.configured);
      if (configured[0]) setProvider(configured[0].id);
      const preferred = DIRECTOR_PREFERENCE.find((id) => configured.some((p) => p.id === id)) ?? configured[0]?.id ?? '';
      setDirector(preferred);
      setParticipants(configured.map((p) => p.id)); // Todas as IAs configuradas participam por padrão, cada uma na sua função.
    }).catch((e) => setError(e.message));
  }, []);

  const configured = providers.filter((p) => p.configured);
  const selected = providers.find((p) => p.id === provider);
  const canCollaborate = configured.length >= 2;

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    setSingle(null);
    setCollabId(null);
    try {
      if (mode === 'single') {
        setSingle(await api<AIRequestDetail>('/ai/requests', {
          method: 'POST',
          body: { provider, prompt, system: system || undefined, title: title || undefined, model: model || undefined },
        }));
      } else {
        const { id } = await api<{ id: string }>('/ai/collaborations', {
          method: 'POST',
          body: {
            prompt, director, system: system || undefined, title: title || undefined,
            participants: chooseParticipants ? participants : undefined,
          },
        });
        setCollabId(id);
      }
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const toggleParticipant = (id: string) =>
    setParticipants((list) => (list.includes(id) ? list.filter((x) => x !== id) : [...list, id]));

  const invalid = !prompt.trim() || (mode === 'single'
    ? !provider
    : !director || !canCollaborate || (chooseParticipants && participants.length === 0));

  return (
    <div className="stack">
      <div className="page-head">
        <div>
          <h1>Console</h1>
          <p>Peça a uma IA, ou deixe o agente diretor coordenar várias. Tudo fica salvo no histórico.</p>
        </div>
      </div>
      {configured.length === 0 && providers.length > 0 && (
        <div className="alert info">Nenhuma IA configurada. Preencha as chaves no backend e teste em <Link to="/agentes">Agentes de IA</Link>.</div>
      )}
      {error && <div className="alert error">{error}</div>}

      <form className="card" onSubmit={submit}>
        <div className="segmented" role="tablist" aria-label="Modo">
          <button type="button" role="tab" aria-selected={mode === 'single'} className={mode === 'single' ? 'on' : ''} onClick={() => setMode('single')}>
            Uma IA
          </button>
          <button type="button" role="tab" aria-selected={mode === 'collaborative'} className={mode === 'collaborative' ? 'on' : ''} onClick={() => setMode('collaborative')}>
            Colaborativo (agente diretor)
          </button>
        </div>

        {mode === 'single' ? (
          <div className="grid grid-3">
            <div className="field">
              <label htmlFor="provider">Inteligência artificial</label>
              <select id="provider" value={provider} onChange={(e) => setProvider(e.target.value)} required>
                <option value="" disabled>Selecione</option>
                {providers.map((p) => (
                  <option key={p.id} value={p.id} disabled={!p.configured}>{p.label}{p.configured ? '' : ' — sem chave'}</option>
                ))}
              </select>
            </div>
            <div className="field">
              <label htmlFor="model">Modelo (opcional)</label>
              <input id="model" placeholder={selected?.defaultModel ?? ''} value={model} onChange={(e) => setModel(e.target.value)} />
            </div>
            <div className="field">
              <label htmlFor="title">Título (opcional, para achar no histórico)</label>
              <input id="title" value={title} onChange={(e) => setTitle(e.target.value)} maxLength={200} />
            </div>
          </div>
        ) : (
          <>
            <p className="small text-2">
              O diretor divide a tarefa entre as IAs, cada uma faz sua parte, uma revisa o trabalho da outra e o diretor
              entrega a versão consolidada com uma recomendação final. Leva alguns minutos e consome mais créditos de IA do que o modo de uma IA.
            </p>
            {!canCollaborate && (
              <div className="alert info">O modo colaborativo precisa de pelo menos duas IAs configuradas. Hoje há {configured.length}.</div>
            )}
            <div className="grid grid-3">
              <div className="field">
                <label htmlFor="director">Agente diretor</label>
                <select id="director" value={director} onChange={(e) => setDirector(e.target.value)} required>
                  {providers.map((p) => (
                    <option key={p.id} value={p.id} disabled={!p.configured}>{p.label}{p.configured ? '' : ' — sem chave'}</option>
                  ))}
                </select>
              </div>
              <div className="field">
                <label>Quem participa</label>
                <label className="checkbox"><input type="radio" name="who" checked={!chooseParticipants} onChange={() => setChooseParticipants(false)} /> O diretor decide</label>
                <label className="checkbox"><input type="radio" name="who" checked={chooseParticipants} onChange={() => setChooseParticipants(true)} /> Eu escolho</label>
                {chooseParticipants && (
                  <div style={{ marginTop: 6, paddingLeft: 22 }}>
                    {providers.map((p) => (
                      <label key={p.id} className="checkbox">
                        <input type="checkbox" disabled={!p.configured} checked={p.configured && participants.includes(p.id)} onChange={() => toggleParticipant(p.id)} />
                        {p.label}{p.configured ? '' : ' (sem chave)'}
                      </label>
                    ))}
                  </div>
                )}
              </div>
              <div className="field">
                <label htmlFor="title2">Título (opcional)</label>
                <input id="title2" value={title} onChange={(e) => setTitle(e.target.value)} maxLength={200} />
              </div>
            </div>
          </>
        )}

        <div className="field">
          <label htmlFor="system">Instruções de papel (opcional)</label>
          <textarea id="system" style={{ minHeight: 70 }} placeholder="Ex.: Público: tutores de cães. Tom acessível. Sem doses de medicamentos." value={system} onChange={(e) => setSystem(e.target.value)} />
        </div>
        <div className="field">
          <label htmlFor="prompt">Solicitação</label>
          <textarea id="prompt" value={prompt} onChange={(e) => setPrompt(e.target.value)} required />
        </div>
        <button className="primary" type="submit" disabled={busy || invalid}>
          {busy ? (mode === 'single' ? 'Aguardando resposta…' : 'Iniciando…') : mode === 'single' ? 'Enviar' : 'Iniciar tarefa colaborativa'}
        </button>
      </form>

      {single && (
        <div className="stack">
          {single.responses.map((r) => <ResponseCard key={r.id} response={r} requestId={single.request.id} />)}
          <p className="small"><Link to={`/historico/${single.request.id}`}>Abrir no histórico</Link></p>
        </div>
      )}
      {collabId && (
        <div className="stack">
          <p className="small text-2">
            Pode sair desta tela: a tarefa continua rodando e fica no <Link to={`/historico/${collabId}`}>histórico</Link>.
          </p>
          <CollaborationView requestId={collabId} />
        </div>
      )}
    </div>
  );
}
