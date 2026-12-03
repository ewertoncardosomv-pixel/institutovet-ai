-- Etapa 18: lançamentos de custos externos não medidos automaticamente por tokens.
CREATE TABLE studio_external_costs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  lesson_id UUID REFERENCES studio_lessons(id) ON DELETE SET NULL,
  provider TEXT NOT NULL CHECK (provider IN ('openai','gemini','anthropic','heygen','elevenlabs','cloudflare','other')),
  service TEXT NOT NULL CHECK (length(trim(service)) BETWEEN 2 AND 160),
  amount_usd NUMERIC(14,6) NOT NULL CHECK (amount_usd >= 0),
  quantity NUMERIC(14,4) NOT NULL DEFAULT 1 CHECK (quantity > 0),
  reference TEXT NOT NULL DEFAULT '',
  notes TEXT NOT NULL DEFAULT '',
  incurred_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  created_by UUID REFERENCES users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX studio_external_costs_incurred_idx ON studio_external_costs (incurred_at DESC);
CREATE INDEX studio_external_costs_lesson_idx ON studio_external_costs (lesson_id);

-- Etapas 19 e 20: diferenciação entre backups manuais, automáticos e cópias de segurança pré-restauração.
ALTER TABLE studio_media_backups ADD COLUMN backup_type TEXT NOT NULL DEFAULT 'manual'
  CHECK (backup_type IN ('manual','auto','pre-restore'));
CREATE INDEX studio_media_backups_type_created_idx ON studio_media_backups (backup_type, created_at DESC);

-- Backups automáticos antigos permanecem no histórico como retidos, embora seus arquivos sejam apagados.
ALTER TABLE studio_media_backups DROP CONSTRAINT IF EXISTS studio_media_backups_status_check;
ALTER TABLE studio_media_backups ADD CONSTRAINT studio_media_backups_status_check
  CHECK (status IN ('completed','failed','pruned'));
