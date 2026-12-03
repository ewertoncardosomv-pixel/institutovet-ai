-- Etapa 8: calendário de marketing e redes sociais.
CREATE TABLE marketing_posts (
  id               UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  channel          TEXT NOT NULL CHECK (channel IN ('instagram', 'facebook', 'linkedin', 'youtube', 'tiktok', 'whatsapp', 'email', 'blog', 'outro')),
  planned_date     DATE NOT NULL,
  topic            TEXT NOT NULL,                 -- tema do post
  objective        TEXT NOT NULL DEFAULT '',      -- ex.: divulgar curso, educar, engajar
  format           TEXT NOT NULL DEFAULT '',      -- ex.: carrossel, reels, texto, vídeo
  angle            TEXT NOT NULL DEFAULT '',      -- abordagem/gancho sugerido
  status           TEXT NOT NULL DEFAULT 'idea' CHECK (status IN ('idea', 'in_production', 'ready', 'published', 'cancelled')),
  -- Material de base (o texto gerado só pode usar isto como fonte de fatos)
  catalog_item_id  UUID REFERENCES catalog_items(id) ON DELETE SET NULL,
  trend_request_id UUID REFERENCES ai_requests(id) ON DELETE SET NULL,
  trend_index      INTEGER,                       -- posição da tendência no relatório
  article_id       UUID REFERENCES content_items(id) ON DELETE SET NULL,
  -- Texto do post (na Central de Conteúdo, com aprovação)
  content_item_id  UUID REFERENCES content_items(id) ON DELETE SET NULL,
  published_url    TEXT,
  published_at     TIMESTAMPTZ,
  notes            TEXT NOT NULL DEFAULT '',
  plan_request_id  UUID REFERENCES ai_requests(id) ON DELETE SET NULL,  -- planejamento com IA que sugeriu este post
  version          INTEGER NOT NULL DEFAULT 1,
  created_by       UUID REFERENCES users(id) ON DELETE SET NULL,
  updated_by       UUID REFERENCES users(id) ON DELETE SET NULL,
  created_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at       TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX marketing_posts_date_idx ON marketing_posts (planned_date, channel);
