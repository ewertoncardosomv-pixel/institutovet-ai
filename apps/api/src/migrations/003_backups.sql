-- Etapa 3: registro dos backups do banco de dados.
CREATE TABLE backups (
  id           BIGSERIAL PRIMARY KEY,
  kind         TEXT NOT NULL CHECK (kind IN ('auto', 'manual', 'pre-restore')),
  status       TEXT NOT NULL CHECK (status IN ('running', 'completed', 'failed', 'pruned')),
  file_name    TEXT,
  size_bytes   BIGINT,
  sha256       TEXT,
  copy_path    TEXT,
  copy_error   TEXT,
  error        TEXT,
  created_by   UUID REFERENCES users(id) ON DELETE SET NULL,
  started_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  finished_at  TIMESTAMPTZ
);
CREATE INDEX backups_started_at_idx ON backups (started_at DESC);
