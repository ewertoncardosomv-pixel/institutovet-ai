-- Etapas 12–14: aprovação humana do vídeo final e biblioteca versionada.
ALTER TABLE studio_lessons
  ADD COLUMN video_approved_at TIMESTAMPTZ,
  ADD COLUMN video_approved_by UUID REFERENCES users(id) ON DELETE SET NULL,
  ADD COLUMN video_approval_note TEXT NOT NULL DEFAULT '';

CREATE TABLE studio_video_library (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  lesson_id UUID NOT NULL REFERENCES studio_lessons(id) ON DELETE CASCADE,
  version INTEGER NOT NULL CHECK (version > 0),
  title TEXT NOT NULL,
  course_name TEXT NOT NULL DEFAULT '',
  discipline TEXT NOT NULL DEFAULT '',
  teacher_name TEXT NOT NULL DEFAULT '',
  modality TEXT NOT NULL CHECK (modality IN ('avatar','whiteboard','ilustrada','hibrida')),
  file_path TEXT NOT NULL,
  duration_ms INTEGER CHECK (duration_ms IS NULL OR duration_ms > 0),
  approved_by UUID REFERENCES users(id) ON DELETE SET NULL,
  approved_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  approval_note TEXT NOT NULL DEFAULT '',
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (lesson_id, version)
);
CREATE INDEX studio_video_library_search_idx ON studio_video_library USING GIN
  (to_tsvector('simple', coalesce(title,'') || ' ' || coalesce(course_name,'') || ' ' || coalesce(discipline,'') || ' ' || coalesce(teacher_name,'')));
CREATE INDEX studio_video_library_approved_at_idx ON studio_video_library (approved_at DESC);
