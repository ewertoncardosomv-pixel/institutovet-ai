import { useState, type ReactNode } from 'react';
import type { AIResponse } from '../lib/api';
import { fmtMs, fmtNumber, PROVIDER_COLOR_VAR, PROVIDER_SHORT } from '../lib/format';
import { CreateContentButton } from './CreateContentButton';

export function CopyButton({ text }: { text: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <button className="small" onClick={async () => {
      await navigator.clipboard.writeText(text);
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    }}>{copied ? 'Copiado' : 'Copiar'}</button>
  );
}

export function ProviderName({ id }: { id: string }) {
  return (
    <span className="row" style={{ gap: 6, display: 'inline-flex' }}>
      <span className="dot" style={{ background: PROVIDER_COLOR_VAR[id] ?? 'var(--muted)' }} />
      <strong>{PROVIDER_SHORT[id] ?? id}</strong>
    </span>
  );
}

/** Uma resposta de IA. `collapsible` mostra só o cabeçalho até o usuário abrir. */
export function ResponseCard({ response: r, heading, collapsible = false, requestId }: {
  response: AIResponse; heading?: ReactNode; collapsible?: boolean; requestId?: string;
}) {
  const [open, setOpen] = useState(!collapsible);
  return (
    <div className="card">
      <div className="row">
        <ProviderName id={r.provider} />
        {heading && <span className="text-2">{heading}</span>}
        <span className="mono muted small">{r.model}</span>
        <span className="spacer" />
        {r.error ? <span className="badge bad">✕ Falhou</span> : <span className="badge good">✓ Respondeu</span>}
        <span className="small text-2">{fmtMs(r.latency_ms)}</span>
        {r.input_tokens !== null && <span className="small text-2">{fmtNumber(r.input_tokens)} → {fmtNumber(r.output_tokens)} tokens</span>}
        {!r.error && r.output && <CopyButton text={r.output} />}
        {requestId && !r.error && r.output && (r.role === 'answer' || r.role === 'contribution') && <CreateContentButton requestId={requestId} responseId={r.id} />}
        {collapsible && <button className="small" onClick={() => setOpen(!open)}>{open ? 'Recolher' : 'Ver'}</button>}
      </div>
      {open && (
        <div style={{ marginTop: 10 }}>
          {r.task && r.role === 'contribution' && <p className="small text-2"><strong>Tarefa:</strong> {r.task}</p>}
          {r.error ? <div className="alert error" style={{ marginBottom: 0 }}>{r.error}</div> : <div className="output">{r.output || '(resposta vazia)'}</div>}
        </div>
      )}
    </div>
  );
}
