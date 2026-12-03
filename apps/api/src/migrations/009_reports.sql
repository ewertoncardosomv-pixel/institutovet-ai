-- Etapa 9: relatórios gerenciais.
-- Preços por modelo informados pelo administrador (a partir das faturas/tabelas oficiais).
-- O sistema NÃO tem preços próprios: sem preço cadastrado, não estima custo.
CREATE TABLE ai_model_prices (
  model               TEXT PRIMARY KEY,
  input_usd_per_mtok  NUMERIC(12, 4) NOT NULL CHECK (input_usd_per_mtok >= 0),
  output_usd_per_mtok NUMERIC(12, 4) NOT NULL CHECK (output_usd_per_mtok >= 0),
  source_note         TEXT NOT NULL DEFAULT '',   -- de onde veio o preço (ex.: "tabela OpenAI, nov/2026")
  updated_by          UUID REFERENCES users(id) ON DELETE SET NULL,
  updated_at          TIMESTAMPTZ NOT NULL DEFAULT now()
);
