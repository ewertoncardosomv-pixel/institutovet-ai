-- Etapas 21 a 23: biblioteca vetorial revisada e associação às cenas do quadro branco.
CREATE TABLE studio_whiteboard_assets (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  title TEXT NOT NULL CHECK (length(trim(title)) BETWEEN 3 AND 200),
  category TEXT NOT NULL CHECK (length(trim(category)) BETWEEN 2 AND 100),
  description TEXT NOT NULL DEFAULT '',
  svg_content TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','approved','rejected')),
  created_by UUID REFERENCES users(id) ON DELETE SET NULL,
  reviewed_by UUID REFERENCES users(id) ON DELETE SET NULL,
  reviewed_at TIMESTAMPTZ,
  review_note TEXT NOT NULL DEFAULT '',
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX studio_whiteboard_assets_status_category_idx ON studio_whiteboard_assets(status, category, title);
ALTER TABLE studio_scenes ADD COLUMN whiteboard_asset_id UUID REFERENCES studio_whiteboard_assets(id) ON DELETE SET NULL;
