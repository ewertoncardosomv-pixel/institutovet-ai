-- Etapa 14: atendimento por WhatsApp (API oficial da Meta, WhatsApp Cloud API).
-- Mensagens são dados pessoais: acesso por permissão própria; anonimizar o interessado apaga o conteúdo.
CREATE TABLE wa_conversations (
  id               UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  wa_id            TEXT NOT NULL UNIQUE,          -- número da pessoa no formato da Meta (só dígitos)
  contact_name     TEXT NOT NULL DEFAULT '',      -- nome do perfil do WhatsApp
  lead_id          UUID REFERENCES leads(id) ON DELETE SET NULL,
  last_inbound_at  TIMESTAMPTZ,                   -- abre a janela de 24 h para resposta livre
  last_message_at  TIMESTAMPTZ,
  unread           INTEGER NOT NULL DEFAULT 0,
  opted_out_at     TIMESTAMPTZ,                   -- pediu para parar; só volta a receber se escrever de novo depois disso
  created_at       TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX wa_conversations_last_idx ON wa_conversations (last_message_at DESC);

CREATE TABLE wa_messages (
  id               UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  conversation_id  UUID NOT NULL REFERENCES wa_conversations(id) ON DELETE CASCADE,
  wa_message_id    TEXT UNIQUE,                   -- id da Meta (evita duplicar quando a Meta reenvia)
  direction        TEXT NOT NULL CHECK (direction IN ('in', 'out')),
  type             TEXT NOT NULL DEFAULT 'text',
  body             TEXT NOT NULL DEFAULT '',
  status           TEXT NOT NULL DEFAULT 'received' CHECK (status IN ('received', 'sending', 'sent', 'delivered', 'read', 'failed')),
  error            TEXT,
  ai_request_id    UUID,                          -- quando o texto partiu de uma sugestão da IA
  sent_by          UUID REFERENCES users(id) ON DELETE SET NULL,
  sent_at          TIMESTAMPTZ NOT NULL DEFAULT now(),   -- horário informado pela Meta (entrada) ou do envio (saída)
  created_at       TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX wa_messages_conv_idx ON wa_messages (conversation_id, sent_at);
