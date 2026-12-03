-- Etapa 10: integrações externas (Hotmart, Cloudflare). Guarda o resultado do último teste de cada uma.
CREATE TABLE integration_tests (
  id          BIGSERIAL PRIMARY KEY,
  integration TEXT NOT NULL CHECK (integration IN ('hotmart', 'cloudflare')),
  ok          BOOLEAN NOT NULL,
  message     TEXT NOT NULL,
  details     JSONB,
  tested_by   UUID REFERENCES users(id) ON DELETE SET NULL,
  tested_at   TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX integration_tests_last_idx ON integration_tests (integration, tested_at DESC);
