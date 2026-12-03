-- Etapa 10: geração de vídeo do professor via HeyGen. Guarda apenas metadados; a chave fica no .env.
ALTER TABLE studio_lessons
  ADD COLUMN heygen_video_id TEXT,
  ADD COLUMN heygen_video_status TEXT CHECK (heygen_video_status IS NULL OR heygen_video_status IN ('pending','processing','completed','failed','unknown')),
  ADD COLUMN heygen_video_url TEXT,
  ADD COLUMN heygen_video_failure TEXT,
  ADD COLUMN heygen_video_duration_seconds NUMERIC(10,2),
  ADD COLUMN heygen_video_generated_at TIMESTAMPTZ,
  ADD COLUMN heygen_generation_attempt INTEGER NOT NULL DEFAULT 0 CHECK (heygen_generation_attempt >= 0);

CREATE INDEX studio_lessons_heygen_video_id_idx
  ON studio_lessons (heygen_video_id) WHERE heygen_video_id IS NOT NULL;
