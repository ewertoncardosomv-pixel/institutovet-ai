-- AI Studio, semana 2: narração TTS por cena, mantendo os arquivos fora do banco.
ALTER TABLE studio_scenes
  ADD COLUMN audio_path TEXT,
  ADD COLUMN audio_mime TEXT,
  ADD COLUMN audio_duration_ms INTEGER CHECK (audio_duration_ms IS NULL OR audio_duration_ms > 0),
  ADD COLUMN audio_model TEXT,
  ADD COLUMN audio_voice TEXT,
  ADD COLUMN audio_cost_usd NUMERIC(12,6),
  ADD COLUMN audio_generated_at TIMESTAMPTZ;

CREATE INDEX studio_scenes_audio_idx ON studio_scenes (lesson_id, sequence) WHERE audio_path IS NOT NULL;
