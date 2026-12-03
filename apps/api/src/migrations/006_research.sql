-- Etapa 6: pesquisa de tendências com busca na internet.
ALTER TABLE ai_requests DROP CONSTRAINT ai_requests_mode_check;
ALTER TABLE ai_requests ADD CONSTRAINT ai_requests_mode_check
  CHECK (mode IN ('single', 'collaborative', 'pipeline', 'research'));

-- Relatório consolidado e validado (tendências com fontes verificadas).
ALTER TABLE ai_requests ADD COLUMN report JSONB;

-- Páginas consultadas por cada IA (vêm dos metadados oficiais da API de busca, não do texto da IA)
-- e as buscas que ela fez.
ALTER TABLE ai_responses ADD COLUMN sources JSONB, ADD COLUMN queries TEXT[];
