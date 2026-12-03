-- Etapa 11: cópia versionada do site (Cloudflare Pages, envio direto), auditoria de SEO e alterações com aprovação.

-- Conteúdo dos arquivos, sem repetição (versões diferentes reaproveitam o mesmo arquivo).
CREATE TABLE site_blobs (
  sha256     TEXT PRIMARY KEY,
  content    BYTEA NOT NULL,
  size       INTEGER NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Cada versão do site: cópia do que está publicado ('crawl') ou versão com alterações aprovadas ('edit').
CREATE TABLE site_snapshots (
  id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  kind        TEXT NOT NULL CHECK (kind IN ('crawl', 'edit')),
  base_url    TEXT NOT NULL,
  parent_id   UUID REFERENCES site_snapshots(id) ON DELETE SET NULL,
  note        TEXT NOT NULL DEFAULT '',
  files       INTEGER NOT NULL DEFAULT 0,
  bytes       BIGINT NOT NULL DEFAULT 0,
  warnings    JSONB NOT NULL DEFAULT '[]',
  broken      JSONB NOT NULL DEFAULT '[]',    -- links internos que não abriram na cópia
  created_by  UUID REFERENCES users(id) ON DELETE SET NULL,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  exported_at TIMESTAMPTZ
);

CREATE TABLE site_snapshot_files (
  snapshot_id  UUID NOT NULL REFERENCES site_snapshots(id) ON DELETE CASCADE,
  path         TEXT NOT NULL,                 -- caminho dentro do site, ex.: cursos/index.html
  sha256       TEXT NOT NULL REFERENCES site_blobs(sha256),
  content_type TEXT NOT NULL DEFAULT '',
  PRIMARY KEY (snapshot_id, path)
);

-- Alterações propostas (por IA ou pessoa) — só entram no site depois de aprovadas.
CREATE TABLE site_changes (
  id                  UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  snapshot_id         UUID NOT NULL REFERENCES site_snapshots(id) ON DELETE CASCADE,
  path                TEXT NOT NULL,
  field               TEXT NOT NULL CHECK (field IN ('title', 'description')),
  before_value        TEXT NOT NULL DEFAULT '',
  after_value         TEXT NOT NULL,
  reason              TEXT NOT NULL DEFAULT '',
  status              TEXT NOT NULL DEFAULT 'proposed' CHECK (status IN ('proposed', 'approved', 'rejected', 'applied')),
  ai_request_id       UUID REFERENCES ai_requests(id) ON DELETE SET NULL,
  created_by          UUID REFERENCES users(id) ON DELETE SET NULL,
  created_at          TIMESTAMPTZ NOT NULL DEFAULT now(),
  reviewed_by         UUID REFERENCES users(id) ON DELETE SET NULL,
  reviewed_at         TIMESTAMPTZ,
  review_note         TEXT NOT NULL DEFAULT '',
  applied_snapshot_id UUID REFERENCES site_snapshots(id) ON DELETE SET NULL
);
CREATE INDEX site_changes_snapshot_idx ON site_changes (snapshot_id, status);
