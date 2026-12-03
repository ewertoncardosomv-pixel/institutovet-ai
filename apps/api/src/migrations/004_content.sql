-- Etapa 4: central de conteúdo com fluxo de aprovação.
CREATE TABLE content_items (
  id                 UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  type               TEXT NOT NULL CHECK (type IN ('article', 'course_page', 'ebook_page', 'social_post', 'other')),
  status             TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'in_review', 'approved', 'rejected', 'published')),
  title              TEXT NOT NULL,
  slug               TEXT NOT NULL DEFAULT '',
  body               TEXT NOT NULL DEFAULT '',
  excerpt            TEXT NOT NULL DEFAULT '',
  seo_title          TEXT NOT NULL DEFAULT '',
  seo_description    TEXT NOT NULL DEFAULT '',
  focus_keyword      TEXT NOT NULL DEFAULT '',
  version            INTEGER NOT NULL DEFAULT 1,
  source_request_id  UUID REFERENCES ai_requests(id) ON DELETE SET NULL,
  created_by         UUID REFERENCES users(id) ON DELETE SET NULL,
  updated_by         UUID REFERENCES users(id) ON DELETE SET NULL,
  submitted_by       UUID REFERENCES users(id) ON DELETE SET NULL,
  submitted_at       TIMESTAMPTZ,
  approved_by        UUID REFERENCES users(id) ON DELETE SET NULL,
  approved_at        TIMESTAMPTZ,
  approved_version   INTEGER,
  published_url      TEXT,
  published_by       UUID REFERENCES users(id) ON DELETE SET NULL,
  published_at       TIMESTAMPTZ,
  created_at         TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at         TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX content_items_status_idx ON content_items (status, updated_at DESC);

-- Cada versão salva (para histórico e para saber exatamente o que foi aprovado).
CREATE TABLE content_revisions (
  id         BIGSERIAL PRIMARY KEY,
  item_id    UUID NOT NULL REFERENCES content_items(id) ON DELETE CASCADE,
  version    INTEGER NOT NULL,
  snapshot   JSONB NOT NULL,
  edited_by  UUID REFERENCES users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (item_id, version)
);

-- Decisões do fluxo (enviar, aprovar, pedir ajustes, recusar, reabrir, publicar), com observação.
CREATE TABLE content_reviews (
  id         BIGSERIAL PRIMARY KEY,
  item_id    UUID NOT NULL REFERENCES content_items(id) ON DELETE CASCADE,
  action     TEXT NOT NULL CHECK (action IN ('submit', 'approve', 'request_changes', 'reject', 'reopen', 'publish', 'invalidate')),
  from_status TEXT NOT NULL,
  to_status  TEXT NOT NULL,
  version    INTEGER NOT NULL,
  note       TEXT,
  user_id    UUID REFERENCES users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX content_reviews_item_idx ON content_reviews (item_id, created_at);
