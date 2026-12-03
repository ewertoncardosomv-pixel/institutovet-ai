-- Etapa 7: catálogo de cursos e eBooks (dados reais informados pelo InstitutoVet).
CREATE TABLE catalog_items (
  id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  kind            TEXT NOT NULL CHECK (kind IN ('course', 'ebook')),
  status          TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'active', 'archived')),
  title           TEXT NOT NULL,
  subtitle        TEXT NOT NULL DEFAULT '',
  authors         TEXT NOT NULL DEFAULT '',   -- professores / autores e minicurrículo
  summary         TEXT NOT NULL DEFAULT '',   -- do que se trata
  audience        TEXT NOT NULL DEFAULT '',   -- para quem é
  outcomes        TEXT NOT NULL DEFAULT '',   -- o que a pessoa aprende (uma linha por item)
  program         TEXT NOT NULL DEFAULT '',   -- programa do curso / sumário do eBook
  differentials   TEXT NOT NULL DEFAULT '',   -- diferenciais REAIS
  -- curso
  modality        TEXT CHECK (modality IN ('online', 'presencial', 'hibrido')),
  workload_hours  NUMERIC(6, 1) CHECK (workload_hours > 0),
  start_date      DATE,
  location        TEXT NOT NULL DEFAULT '',
  certificate     BOOLEAN,
  -- eBook
  pages           INTEGER CHECK (pages > 0),
  formats         TEXT NOT NULL DEFAULT '',   -- ex.: PDF, ePub, impresso
  isbn            TEXT NOT NULL DEFAULT '',
  -- venda
  price_cents     INTEGER CHECK (price_cents >= 0),
  price_note      TEXT NOT NULL DEFAULT '',   -- ex.: "em até 12x"
  sales_url       TEXT NOT NULL DEFAULT '',
  internal_notes  TEXT NOT NULL DEFAULT '',   -- uso interno, nunca enviado às IAs
  version         INTEGER NOT NULL DEFAULT 1,
  created_by      UUID REFERENCES users(id) ON DELETE SET NULL,
  updated_by      UUID REFERENCES users(id) ON DELETE SET NULL,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at      TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX catalog_items_kind_idx ON catalog_items (kind, status, updated_at DESC);

-- Conteúdos gerados a partir de um curso/eBook ficam ligados a ele.
ALTER TABLE content_items ADD COLUMN catalog_item_id UUID REFERENCES catalog_items(id) ON DELETE SET NULL;
CREATE INDEX content_items_catalog_idx ON content_items (catalog_item_id) WHERE catalog_item_id IS NOT NULL;
