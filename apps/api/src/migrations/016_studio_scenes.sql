-- AI Studio, semana 2: cenas derivadas de uma versão aprovada e imutável do roteiro.
CREATE TABLE studio_scenes (
  id                UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  lesson_id         UUID NOT NULL REFERENCES studio_lessons(id) ON DELETE CASCADE,
  script_id         UUID NOT NULL REFERENCES studio_scripts(id) ON DELETE RESTRICT,
  chapter_index     INTEGER NOT NULL CHECK (chapter_index >= 0),
  segment_index     INTEGER NOT NULL CHECK (segment_index >= 0),
  sequence          INTEGER NOT NULL CHECK (sequence > 0),
  narration_text    TEXT NOT NULL,
  visual_type       TEXT NOT NULL CHECK (visual_type IN ('slide', 'imagem', 'quadro', 'formula', 'esquema', 'avatar')),
  visual_description TEXT NOT NULL DEFAULT '',
  screen_text       TEXT NOT NULL DEFAULT '',
  formula           TEXT NOT NULL DEFAULT '',
  source_codes      TEXT[] NOT NULL DEFAULT '{}',
  estimated_seconds INTEGER NOT NULL CHECK (estimated_seconds > 0),
  status            TEXT NOT NULL DEFAULT 'pendente' CHECK (status IN ('pendente', 'produzindo', 'concluida', 'falhou')),
  created_at        TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (lesson_id, script_id, chapter_index, segment_index),
  UNIQUE (lesson_id, script_id, sequence)
);
CREATE INDEX studio_scenes_lesson_sequence_idx ON studio_scenes (lesson_id, sequence);
