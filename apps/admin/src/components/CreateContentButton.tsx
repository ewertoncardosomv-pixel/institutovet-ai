import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { api } from '../lib/api';
import { useAuth } from '../lib/auth';

/** Transforma uma resposta das IAs (ou o resultado final de uma colaboração) em rascunho de conteúdo. */
export function CreateContentButton({ requestId, responseId, label = 'Criar conteúdo' }: { requestId: string; responseId?: string; label?: string }) {
  const { can } = useAuth();
  const navigate = useNavigate();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  if (!can('content.edit')) return null;
  return (
    <>
      <button className="small" disabled={busy} title="Abre um rascunho na Central de Conteúdo com este texto" onClick={async () => {
        setBusy(true);
        setError(null);
        try {
          const r = await api<{ item: { id: string } }>('/content', { method: 'POST', body: { type: 'article', sourceRequestId: requestId, sourceResponseId: responseId } });
          navigate(`/conteudos/${r.item.id}`);
        } catch (e) {
          setError((e as Error).message);
          setBusy(false);
        }
      }}>{busy ? 'Criando…' : label}</button>
      {error && <span className="small" style={{ color: 'var(--critical)' }}>{error}</span>}
    </>
  );
}
