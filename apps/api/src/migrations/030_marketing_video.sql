-- Vídeo do post (MP4 vertical). Precisa de aprovação própria antes de qualquer envio.
ALTER TABLE marketing_posts
  ADD COLUMN IF NOT EXISTS video_path text,
  ADD COLUMN IF NOT EXISTS video_approved_at timestamptz,
  ADD COLUMN IF NOT EXISTS video_approved_by uuid REFERENCES users(id);
