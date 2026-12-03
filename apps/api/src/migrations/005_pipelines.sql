-- Etapa 5: linhas de produção em sequência (módulo de Artigos).
ALTER TABLE ai_requests DROP CONSTRAINT ai_requests_mode_check;
ALTER TABLE ai_requests ADD CONSTRAINT ai_requests_mode_check CHECK (mode IN ('single', 'collaborative', 'pipeline'));
-- Roteiro usado (ex.: 'revisao') e os campos preenchidos pelo administrador.
ALTER TABLE ai_requests ADD COLUMN template TEXT, ADD COLUMN inputs JSONB;

-- Lista interna de pontos a conferir antes de aprovar (não sai na exportação do conteúdo).
ALTER TABLE content_items ADD COLUMN verification_notes TEXT NOT NULL DEFAULT '';
