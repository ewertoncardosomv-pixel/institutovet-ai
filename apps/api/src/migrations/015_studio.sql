-- InstitutoVet AI Studio, semana 1: professores, autorizações, aulas, etapas e versões do roteiro.
CREATE TABLE studio_teachers (
  id               UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  name             TEXT NOT NULL,
  specialty        TEXT NOT NULL DEFAULT '',
  bio              TEXT NOT NULL DEFAULT '',
  language         TEXT NOT NULL DEFAULT 'pt-BR',
  heygen_avatar_id TEXT NOT NULL DEFAULT '',     -- só utilizável com autorização vigente
  heygen_voice_id  TEXT NOT NULL DEFAULT '',
  voice_provider   TEXT NOT NULL DEFAULT 'gemini' CHECK (voice_provider IN ('gemini', 'elevenlabs', 'heygen')),
  voice_id         TEXT NOT NULL DEFAULT '',
  active           BOOLEAN NOT NULL DEFAULT true,
  version          INTEGER NOT NULL DEFAULT 1,
  created_by       UUID REFERENCES users(id) ON DELETE SET NULL,
  created_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at       TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE TABLE studio_teacher_courses (
  teacher_id      UUID NOT NULL REFERENCES studio_teachers(id) ON DELETE CASCADE,
  catalog_item_id UUID NOT NULL REFERENCES catalog_items(id) ON DELETE CASCADE,
  PRIMARY KEY (teacher_id, catalog_item_id)
);
-- Autorização expressa de uso de imagem e voz. Sem uma vigente, avatar e voz clonada não são usados.
CREATE TABLE studio_consents (
  id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  teacher_id    UUID NOT NULL REFERENCES studio_teachers(id) ON DELETE CASCADE,
  scope         TEXT NOT NULL CHECK (scope IN ('imagem_voz', 'voz')),
  document_ref  TEXT NOT NULL,                  -- onde está o termo assinado (ex.: "termo assinado em 17/11, pasta RH")
  signed_on     DATE NOT NULL,
  revoked_at    TIMESTAMPTZ,
  revoked_note  TEXT NOT NULL DEFAULT '',
  recorded_by   UUID REFERENCES users(id) ON DELETE SET NULL,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE studio_lessons (
  id               UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  topic            TEXT NOT NULL,                 -- tema da aula
  course_name      TEXT NOT NULL DEFAULT '',
  catalog_item_id  UUID REFERENCES catalog_items(id) ON DELETE SET NULL,
  discipline       TEXT NOT NULL DEFAULT '',
  teacher_id       UUID REFERENCES studio_teachers(id) ON DELETE SET NULL,
  objectives       TEXT NOT NULL DEFAULT '',
  duration_min     INTEGER NOT NULL CHECK (duration_min BETWEEN 1 AND 90),
  modality         TEXT NOT NULL CHECK (modality IN ('avatar', 'whiteboard', 'ilustrada', 'hibrida')),
  language         TEXT NOT NULL DEFAULT 'pt-BR',
  voice            TEXT NOT NULL DEFAULT 'gemini',
  resolution       TEXT NOT NULL DEFAULT '1080p',
  references_text  TEXT NOT NULL DEFAULT '',      -- referências bibliográficas informadas pelo professor
  materials_text   TEXT NOT NULL DEFAULT '',      -- material complementar colado (trecho de livro, notas)
  ai_choices       JSONB NOT NULL,                -- IA de cada etapa: {"pesquisa":"anthropic",...}
  status           TEXT NOT NULL DEFAULT 'rascunho' CHECK (status IN ('rascunho', 'produzindo', 'aguardando_aprovacao', 'roteiro_aprovado', 'falhou')),
  error            TEXT,
  approved_script_id UUID,
  version          INTEGER NOT NULL DEFAULT 1,
  created_by       UUID REFERENCES users(id) ON DELETE SET NULL,
  created_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at       TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Uma linha por etapa executada (as 15 do fluxo; nesta semana, 1 a 6).
CREATE TABLE studio_steps (
  id             UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  lesson_id      UUID NOT NULL REFERENCES studio_lessons(id) ON DELETE CASCADE,
  step           INTEGER NOT NULL CHECK (step BETWEEN 1 AND 15),
  status         TEXT NOT NULL CHECK (status IN ('executando', 'concluida', 'falhou', 'aguardando')),
  provider       TEXT,
  ai_request_ids UUID[] NOT NULL DEFAULT '{}',
  output         JSONB,
  error          TEXT,
  started_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
  finished_at    TIMESTAMPTZ,
  UNIQUE (lesson_id, step)
);

-- Cada versão do roteiro fica guardada; a aprovada é congelada.
CREATE TABLE studio_scripts (
  id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  lesson_id     UUID NOT NULL REFERENCES studio_lessons(id) ON DELETE CASCADE,
  version       INTEGER NOT NULL,
  content       JSONB NOT NULL,
  origin        TEXT NOT NULL CHECK (origin IN ('ia', 'edicao')),
  checks        JSONB NOT NULL,                  -- conferência automática (marcações, contas, unidades, fontes, duração)
  created_by    UUID REFERENCES users(id) ON DELETE SET NULL,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  approved_by   UUID REFERENCES users(id) ON DELETE SET NULL,
  approved_at   TIMESTAMPTZ,
  approval_note TEXT NOT NULL DEFAULT '',
  UNIQUE (lesson_id, version)
);
ALTER TABLE studio_lessons ADD CONSTRAINT studio_lessons_approved_fk FOREIGN KEY (approved_script_id) REFERENCES studio_scripts(id) ON DELETE SET NULL;
