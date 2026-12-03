-- Carrossel do post: uma imagem por slide, geradas em segundo plano e aprovadas em conjunto.
CREATE TABLE IF NOT EXISTS marketing_post_slides (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  post_id uuid NOT NULL REFERENCES marketing_posts(id) ON DELETE CASCADE,
  position integer NOT NULL,
  brief text NOT NULL,
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'ready', 'error')),
  file_path text,
  error_message text,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (post_id, position)
);
ALTER TABLE marketing_posts
  ADD COLUMN IF NOT EXISTS carousel_approved_at timestamptz,
  ADD COLUMN IF NOT EXISTS carousel_approved_by uuid REFERENCES users(id);
