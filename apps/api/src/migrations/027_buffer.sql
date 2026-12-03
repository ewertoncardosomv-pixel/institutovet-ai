-- Publicação nas redes pelo Buffer (o Buffer publica no horário marcado; o sistema só envia post aprovado).
ALTER TABLE integration_tests DROP CONSTRAINT IF EXISTS integration_tests_integration_check;
ALTER TABLE integration_tests ADD CONSTRAINT integration_tests_integration_check CHECK (integration IN ('hotmart', 'cloudflare', 'buffer'));

ALTER TABLE marketing_posts
  ADD COLUMN media_url            TEXT,          -- imagem pública (https) usada no post
  ADD COLUMN buffer_channel_id    TEXT,
  ADD COLUMN buffer_channel_name  TEXT,
  ADD COLUMN buffer_service       TEXT,
  ADD COLUMN buffer_post_id       TEXT,
  ADD COLUMN buffer_status        TEXT,          -- draft | error | needs_approval | scheduled | sending | sent | removed
  ADD COLUMN buffer_due_at        TIMESTAMPTZ,
  ADD COLUMN buffer_error         TEXT,
  ADD COLUMN buffer_sent_text     TEXT,          -- texto exatamente como foi enviado (registro)
  ADD COLUMN buffer_sent_version  INTEGER,       -- versão aprovada do texto que foi enviada
  ADD COLUMN buffer_sent_by       UUID REFERENCES users(id) ON DELETE SET NULL,
  ADD COLUMN buffer_sent_at       TIMESTAMPTZ,   -- quando foi entregue ao Buffer
  ADD COLUMN buffer_synced_at     TIMESTAMPTZ;   -- última consulta de situação
CREATE UNIQUE INDEX marketing_posts_buffer_post_uidx ON marketing_posts (buffer_post_id) WHERE buffer_post_id IS NOT NULL;
