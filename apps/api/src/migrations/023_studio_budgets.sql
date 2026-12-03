-- Etapa 16: limites operacionais de custo do AI Studio.
CREATE TABLE studio_cost_budgets (
  id SMALLINT PRIMARY KEY DEFAULT 1 CHECK (id = 1),
  monthly_limit_usd NUMERIC(12,4) CHECK (monthly_limit_usd IS NULL OR monthly_limit_usd >= 0),
  per_lesson_limit_usd NUMERIC(12,4) CHECK (per_lesson_limit_usd IS NULL OR per_lesson_limit_usd >= 0),
  updated_by UUID REFERENCES users(id) ON DELETE SET NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
INSERT INTO studio_cost_budgets (id) VALUES (1) ON CONFLICT DO NOTHING;
