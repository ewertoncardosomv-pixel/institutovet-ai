-- AI Studio: rastreio de montagem, exportação e legendas por aula.
ALTER TABLE studio_lessons
  ADD COLUMN video_path TEXT,
  ADD COLUMN subtitles_path TEXT,
  ADD COLUMN video_duration_ms INTEGER CHECK (video_duration_ms IS NULL OR video_duration_ms > 0),
  ADD COLUMN video_generated_at TIMESTAMPTZ;
