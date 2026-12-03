-- Etapa 2: modo colaborativo com agente diretor.
ALTER TABLE ai_requests
  ADD COLUMN director     TEXT,
  ADD COLUMN participants TEXT[],
  ADD COLUMN phase        TEXT,
  ADD COLUMN plan         JSONB,
  ADD COLUMN final_output TEXT,
  ADD COLUMN error        TEXT;

-- Papel de cada resposta: 'answer' (modo uma IA), 'plan', 'contribution', 'review', 'final'.
-- task = a tarefa específica que o diretor atribuiu (quando houver).
ALTER TABLE ai_responses ADD COLUMN task TEXT;
ALTER TABLE ai_responses ADD CONSTRAINT ai_responses_role_check
  CHECK (role IN ('answer', 'plan', 'contribution', 'review', 'final'));
