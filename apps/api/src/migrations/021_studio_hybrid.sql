-- Armazena o arquivo do avatar baixado do HeyGen e o vídeo híbrido final.
ALTER TABLE studio_lessons
  ADD COLUMN heygen_video_file_path TEXT,
  ADD COLUMN hybrid_video_path TEXT,
  ADD COLUMN hybrid_video_generated_at TIMESTAMPTZ;
