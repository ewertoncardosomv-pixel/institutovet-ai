-- Etapa 17: registro de cópias de segurança dos arquivos do AI Studio.
CREATE TABLE studio_media_backups (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  folder_name TEXT NOT NULL UNIQUE,
  file_count INTEGER NOT NULL DEFAULT 0 CHECK (file_count >= 0),
  size_bytes BIGINT NOT NULL DEFAULT 0 CHECK (size_bytes >= 0),
  manifest_sha256 TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('completed','failed')),
  error TEXT NOT NULL DEFAULT '',
  created_by UUID REFERENCES users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX studio_media_backups_created_idx ON studio_media_backups (created_at DESC);
