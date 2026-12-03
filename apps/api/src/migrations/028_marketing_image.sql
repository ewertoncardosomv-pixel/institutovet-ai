-- Imagem gerada por IA para o post do calendário. Fica guardada na pasta de mídia; só vira link público depois.
ALTER TABLE marketing_posts
  ADD COLUMN IF NOT EXISTS image_path text,
  ADD COLUMN IF NOT EXISTS image_prompt text,
  ADD COLUMN IF NOT EXISTS image_provider text,
  ADD COLUMN IF NOT EXISTS image_approved_at timestamptz,
  ADD COLUMN IF NOT EXISTS image_approved_by uuid REFERENCES users(id);
