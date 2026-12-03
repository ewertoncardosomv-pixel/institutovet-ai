-- Etapa 1: usuários, permissões, auditoria, histórico de IA e testes de conexão.
CREATE EXTENSION IF NOT EXISTS pgcrypto;

CREATE TABLE users (
  id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  name          TEXT NOT NULL,
  email         TEXT NOT NULL,
  password_hash TEXT NOT NULL,
  is_superadmin BOOLEAN NOT NULL DEFAULT false,
  is_active     BOOLEAN NOT NULL DEFAULT true,
  last_login_at TIMESTAMPTZ,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX users_email_unique ON users (lower(email));

-- Permissões individuais por usuário (o superadmin tem todas implicitamente).
CREATE TABLE user_permissions (
  user_id    UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  permission TEXT NOT NULL,
  PRIMARY KEY (user_id, permission)
);

-- Registro de todas as alterações e ações relevantes.
CREATE TABLE audit_logs (
  id         BIGSERIAL PRIMARY KEY,
  user_id    UUID REFERENCES users(id) ON DELETE SET NULL,
  action     TEXT NOT NULL,
  entity     TEXT,
  entity_id  TEXT,
  details    JSONB NOT NULL DEFAULT '{}'::jsonb,
  ip         TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX audit_logs_created_at_idx ON audit_logs (created_at DESC);

-- Cada solicitação feita às IAs.
-- mode: 'single' (uma IA) nesta etapa; 'collaborative' entra com o agente diretor (Etapa 2).
CREATE TABLE ai_requests (
  id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id       UUID REFERENCES users(id) ON DELETE SET NULL,
  mode          TEXT NOT NULL CHECK (mode IN ('single', 'collaborative')),
  title         TEXT,
  system_prompt TEXT,
  prompt        TEXT NOT NULL,
  status        TEXT NOT NULL CHECK (status IN ('running', 'completed', 'failed')),
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  finished_at   TIMESTAMPTZ
);
CREATE INDEX ai_requests_created_at_idx ON ai_requests (created_at DESC);

-- Cada resposta de cada IA (uma solicitação pode ter várias respostas).
CREATE TABLE ai_responses (
  id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  request_id    UUID NOT NULL REFERENCES ai_requests(id) ON DELETE CASCADE,
  provider      TEXT NOT NULL,
  model         TEXT NOT NULL,
  role          TEXT NOT NULL DEFAULT 'answer',
  output        TEXT,
  error         TEXT,
  input_tokens  INTEGER,
  output_tokens INTEGER,
  latency_ms    INTEGER,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX ai_responses_request_idx ON ai_responses (request_id);
CREATE INDEX ai_responses_provider_created_idx ON ai_responses (provider, created_at DESC);

-- Resultado dos testes de conexão de cada IA.
CREATE TABLE ai_provider_tests (
  id         BIGSERIAL PRIMARY KEY,
  provider   TEXT NOT NULL,
  model      TEXT NOT NULL,
  ok         BOOLEAN NOT NULL,
  error      TEXT,
  latency_ms INTEGER,
  tested_by  UUID REFERENCES users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX ai_provider_tests_provider_idx ON ai_provider_tests (provider, created_at DESC);
