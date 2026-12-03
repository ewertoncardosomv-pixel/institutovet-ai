-- AI Studio, semana 2: visuais vetoriais locais derivados das cenas aprovadas.
ALTER TABLE studio_scenes
  ADD COLUMN visual_path TEXT,
  ADD COLUMN visual_generated_at TIMESTAMPTZ;

CREATE INDEX studio_scenes_visual_idx ON studio_scenes (lesson_id, sequence) WHERE visual_path IS NOT NULL;
