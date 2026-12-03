import { useCallback, useEffect, useRef, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { api, type ProviderInfo } from '../lib/api';
import { useAuth } from '../lib/auth';
import { fmtDateTime } from '../lib/format';

interface Conversation {
  id: string; wa_id: string; contact_name: string; lead_id: string | null; lead_name: string | null; lead_stage: string | null;
  unread: number; last_message_at: string | null; window_open: boolean; opted_out_at: string | null; last_inbound_at: string | null;
  last: { direction: 'in' | 'out'; body: string; status: string } | null;
}
interface Message { id: string; direction: 'in' | 'out'; type: string; body: string; status: string; error: string | null; sent_at: string; ai_request_id: string | null; sent_by_name: string | null }
interface Status { configured: boolean; missing: string[]; graphVersion: string }

const STATUS_ICON: Record<string, string> = { sending: '…', sent: '✓', delivered: '✓✓', read: '✓✓ lida', failed: '✕ falhou' };
const fmtWa = (w: string) => { const m = /^55(\d{2})(\d{4,5})(\d{4})$/.exec(w); return m ? `(${m[1]}) ${m[2]}-${m[3]}` : `+${w}`; };

export function WhatsAppPage() {
  const { id } = useParams();
  const navigate = useNavigate();
  const { can } = useAuth();
  const [status, setStatus] = useState<Status | null>(null);
  const [list, setList] = useState<Conversation[] | null>(null);
  const [conv, setConv] = useState<(Conversation & { do_not_contact?: boolean }) | null>(null);
  const [messages, setMessages] = useState<Message[]>([]);
  const [text, setText] = useState('');
  const [aiRequestId, setAiRequestId] = useState<string | null>(null);
  const [providers, setProviders] = useState<ProviderInfo[]>([]);
  const [provider, setProvider] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [testMsg, setTestMsg] = useState<string | null>(null);
  const bottom = useRef<HTMLDivElement>(null);

  const loadList = useCallback(() => api<{ conversations: Conversation[] }>('/whatsapp/conversations').then((r) => setList(r.conversations)).catch((e) => setError(e.message)), []);
  const loadConv = useCallback(async () => {
    if (!id) { setConv(null); setMessages([]); return; }
    try {
      const r = await api<{ conversation: Conversation; messages: Message[] }>(`/whatsapp/conversations/${id}`);
      setConv(r.conversation); setMessages(r.messages);
      setList((cur) => cur?.map((c) => (c.id === id ? { ...c, unread: 0 } : c)) ?? cur);
    } catch (e) { setError((e as Error).message); }
  }, [id]);

  useEffect(() => { api<Status>('/whatsapp/status').then(setStatus).catch(() => {}); loadList(); }, [loadList]);
  useEffect(() => { setText(''); setAiRequestId(null); setError(null); loadConv(); }, [loadConv]);
  // Atualiza a cada 10 s enquanto a tela está aberta (mensagens novas chegam pelo webhook).
  useEffect(() => { const t = setInterval(() => { loadList(); loadConv(); }, 10_000); return () => clearInterval(t); }, [loadList, loadConv]);
  useEffect(() => { bottom.current?.scrollIntoView({ block: 'end' }); }, [messages.length]);
  useEffect(() => {
    if (!can('ai.use')) return;
    api<{ providers: ProviderInfo[] }>('/ai/providers').then((r) => {
      setProviders(r.providers);
      const conf = r.providers.filter((p) => p.configured);
      setProvider(conf.find((p) => p.id === 'anthropic')?.id ?? conf[0]?.id ?? '');
    }).catch(() => {});
  }, [can]);

  const run = async (fn: () => Promise<void>) => {
    setBusy(true); setError(null);
    try { await fn(); } catch (e) { setError((e as Error).message); } finally { setBusy(false); }
  };
  const suggest = () => run(async () => {
    const r = await api<{ text: string; requestId: string }>(`/whatsapp/conversations/${id}/suggest`, { method: 'POST', body: { provider } });
    setText(r.text); setAiRequestId(r.requestId);
  });
  const send = () => run(async () => {
    await api(`/whatsapp/conversations/${id}/send`, { method: 'POST', body: { text, aiRequestId } });
    setText(''); setAiRequestId(null);
    await loadConv(); await loadList();
  });

  const pending = /\[(INFORMAÇÃO NECESSÁRIA|FONTE NECESSÁRIA|CONFERIR DOSE)/i.test(text);
  const optedOut = !!conv?.opted_out_at && !(conv.last_inbound_at && conv.last_inbound_at > conv.opted_out_at);
  const name = (c: Conversation) => (c.lead_name && c.lead_name !== 'Contato do WhatsApp' ? c.lead_name : c.contact_name) || fmtWa(c.wa_id);

  return (
    <div className="stack">
      <div className="page-head">
        <div>
          <h1>WhatsApp</h1>
          <p>Conversas do WhatsApp do InstitutoVet. Cada pessoa que escreve entra no Funil de matrículas. A IA sugere a resposta com base na ficha do curso, e <strong>só sai mensagem quando alguém clica em Enviar</strong>.</p>
        </div>
      </div>

      {status && !status.configured && (
        <div className="alert info">
          <strong>O WhatsApp ainda não está ligado ao sistema.</strong> Para funcionar, a Meta precisa entregar as mensagens num endereço seguro (HTTPS) na internet, então o sistema tem de estar num servidor, e não só no computador.
          Também faltam no .env: {status.missing.join(', ')}. O passo a passo está no README (Etapa 14).
        </div>
      )}
      {status?.configured && can('integrations.manage') && (
        <div className="row">
          <button type="button" onClick={() => run(async () => {
            const r = await api<{ number: string; name: string; quality: string }>('/whatsapp/test', { method: 'POST' });
            setTestMsg(`Conectado: ${r.name || 'número'} ${r.number}${r.quality ? ` · qualidade ${r.quality}` : ''}.`);
          })} disabled={busy}>Testar conexão</button>
          {testMsg && <span className="small">{testMsg}</span>}
        </div>
      )}
      {error && <div className="alert error">{error}</div>}

      <div className="wa-layout">
        <div className="card wa-list">
          {!list && <p className="muted small">Carregando…</p>}
          {list?.length === 0 && <p className="muted small">Nenhuma conversa ainda.</p>}
          {list?.map((c) => (
            <button key={c.id} type="button" className={`wa-item${c.id === id ? ' active' : ''}`} onClick={() => navigate(`/whatsapp/${c.id}`)}>
              <div className="row" style={{ justifyContent: 'space-between', gap: 6 }}>
                <strong>{name(c)}</strong>
                {c.unread > 0 && <span className="badge good">{c.unread}</span>}
              </div>
              <span className="small text-2 wa-preview">{c.last ? `${c.last.direction === 'out' ? 'Você: ' : ''}${c.last.body}` : ''}</span>
              <span className="small text-2">{c.last_message_at ? fmtDateTime(c.last_message_at) : ''}{c.window_open ? '' : ' · fora das 24 h'}</span>
            </button>
          ))}
        </div>

        <div className="card wa-chat">
          {!conv && <p className="muted">Escolha uma conversa.</p>}
          {conv && (
            <>
              <div className="row wa-head">
                <div>
                  <strong>{name(conv)}</strong>
                  <div className="small text-2">{fmtWa(conv.wa_id)}{conv.lead_id && <> · <Link to={`/funil/${conv.lead_id}`}>ficha no funil</Link></>}</div>
                </div>
              </div>
              <div className="wa-messages">
                {messages.map((m) => (
                  <div key={m.id} className={`wa-msg ${m.direction}`}>
                    <div style={{ whiteSpace: 'pre-wrap' }}>{m.body}</div>
                    <div className="small text-2">
                      {fmtDateTime(m.sent_at)}
                      {m.direction === 'out' && <> · {STATUS_ICON[m.status] ?? m.status}{m.sent_by_name ? ` · ${m.sent_by_name}` : ''}{m.ai_request_id ? ' · sugestão da IA' : ''}</>}
                    </div>
                    {m.error && <div className="small" style={{ color: 'var(--critical)' }}>{m.error}</div>}
                  </div>
                ))}
                <div ref={bottom} />
              </div>
              {optedOut && <div className="alert error small">Esta pessoa pediu para não receber mais mensagens. Só responda se ela escrever de novo.</div>}
              {!optedOut && !conv.window_open && <div className="alert info small">Passaram mais de 24 horas desde a última mensagem desta pessoa. Pela regra do WhatsApp, só é possível enviar um modelo aprovado pela Meta, o que ainda não está disponível aqui.</div>}
              {can('whatsapp.send') && conv.window_open && !optedOut && (
                <div className="stack wa-compose">
                  <textarea rows={4} value={text} onChange={(e) => setText(e.target.value)} placeholder="Escreva a resposta ou peça uma sugestão à IA" maxLength={4096} />
                  {pending && <div className="alert error small">Complete as marcações [INFORMAÇÃO NECESSÁRIA] antes de enviar.</div>}
                  <div className="row">
                    {can('ai.use') && (
                      <>
                        <select value={provider} onChange={(e) => setProvider(e.target.value)} style={{ width: 'auto' }} aria-label="IA">
                          {providers.map((p) => <option key={p.id} value={p.id} disabled={!p.configured}>{p.label}{p.configured ? '' : ' (sem chave)'}</option>)}
                        </select>
                        <button type="button" onClick={suggest} disabled={busy || !provider}>{busy ? 'Aguarde…' : 'Sugerir resposta'}</button>
                      </>
                    )}
                    <span className="spacer" />
                    <button type="button" className="primary" onClick={send} disabled={busy || !text.trim() || pending || !status?.configured}>Enviar</button>
                  </div>
                </div>
              )}
            </>
          )}
        </div>
      </div>
    </div>
  );
}
