-- Etapa 13: funil de matrículas (interessados em cursos, pós-graduações, imersões e livros).
-- Aqui ficam dados pessoais (nome, telefone, e-mail): acesso por permissão própria, consentimento
-- registrado, exportação e anonimização (LGPD). A auditoria NÃO registra dados pessoais.
CREATE TABLE leads (
  id                UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  name              TEXT NOT NULL,
  phone             TEXT,                 -- normalizado: +55DDDNUMERO
  email             TEXT,                 -- minúsculo
  catalog_item_id   UUID REFERENCES catalog_items(id) ON DELETE SET NULL,
  interest          TEXT NOT NULL DEFAULT '',   -- texto livre quando ainda não há item no catálogo
  stage             TEXT NOT NULL DEFAULT 'novo' CHECK (stage IN ('novo', 'contato', 'proposta', 'matriculado', 'perdido')),
  lost_reason       TEXT NOT NULL DEFAULT '',
  source            TEXT NOT NULL DEFAULT 'manual' CHECK (source IN ('manual', 'whatsapp', 'site', 'instagram', 'indicacao', 'evento', 'hotmart', 'outro')),
  utm_source        TEXT NOT NULL DEFAULT '',
  utm_medium        TEXT NOT NULL DEFAULT '',
  utm_campaign      TEXT NOT NULL DEFAULT '',
  notes             TEXT NOT NULL DEFAULT '',
  owner_id          UUID REFERENCES users(id) ON DELETE SET NULL,
  next_action       TEXT NOT NULL DEFAULT '',
  next_action_at    DATE,
  last_contact_at   TIMESTAMPTZ,
  consent_marketing BOOLEAN NOT NULL DEFAULT false,   -- aceita receber divulgação
  consent_at        TIMESTAMPTZ,
  consent_source    TEXT NOT NULL DEFAULT '',
  do_not_contact    BOOLEAN NOT NULL DEFAULT false,   -- pediu para não ser mais contatado
  hotmart_transaction TEXT REFERENCES hotmart_sales(transaction) ON DELETE SET NULL,
  won_at            TIMESTAMPTZ,
  lost_at           TIMESTAMPTZ,
  anonymized_at     TIMESTAMPTZ,
  version           INTEGER NOT NULL DEFAULT 1,
  created_by        UUID REFERENCES users(id) ON DELETE SET NULL,
  created_at        TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at        TIMESTAMPTZ NOT NULL DEFAULT now()
);
-- Evita cadastrar a mesma pessoa duas vezes (enquanto não anonimizada).
CREATE UNIQUE INDEX leads_phone_uq ON leads (phone) WHERE phone IS NOT NULL AND anonymized_at IS NULL;
CREATE UNIQUE INDEX leads_email_uq ON leads (email) WHERE email IS NOT NULL AND anonymized_at IS NULL;
CREATE INDEX leads_stage_idx ON leads (stage);
CREATE INDEX leads_item_idx ON leads (catalog_item_id);

CREATE TABLE lead_events (
  id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  lead_id     UUID NOT NULL REFERENCES leads(id) ON DELETE CASCADE,
  kind        TEXT NOT NULL CHECK (kind IN ('created', 'stage', 'note', 'contact', 'consent', 'sale_linked', 'anonymized', 'whatsapp_in', 'whatsapp_out')),
  from_stage  TEXT,
  to_stage    TEXT,
  text        TEXT NOT NULL DEFAULT '',
  created_by  UUID REFERENCES users(id) ON DELETE SET NULL,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX lead_events_lead_idx ON lead_events (lead_id, created_at);
