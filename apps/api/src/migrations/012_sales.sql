-- Etapa 12: inteligência comercial (vendas importadas da Hotmart).
-- Privacidade: NÃO guarda nome, e-mail, telefone nem documento do comprador. Só um código anônimo
-- (hash SHA-256 do e-mail normalizado + segredo do sistema) para contar clientes que voltam a comprar.
CREATE TABLE hotmart_sales (
  transaction        TEXT PRIMARY KEY,
  product_id         BIGINT,
  product_name       TEXT NOT NULL DEFAULT '',
  status             TEXT NOT NULL,
  order_date         TIMESTAMPTZ,
  approved_date      TIMESTAMPTZ,
  price_value        NUMERIC(14, 2),
  currency           TEXT NOT NULL DEFAULT '',
  hotmart_fee        NUMERIC(14, 2),
  payment_type       TEXT NOT NULL DEFAULT '',
  installments       INTEGER,
  is_subscription    BOOLEAN,
  recurrency_number  INTEGER,
  offer_code         TEXT NOT NULL DEFAULT '',
  source             TEXT NOT NULL DEFAULT '',   -- purchase.tracking.source
  source_sck         TEXT NOT NULL DEFAULT '',   -- purchase.tracking.source_sck (origem informada no link)
  commission_as      TEXT NOT NULL DEFAULT '',   -- papel da conta na venda (PRODUCER, AFFILIATE, ...)
  buyer_key          TEXT,                       -- código anônimo do comprador
  first_import_id    UUID,
  imported_at        TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at         TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX hotmart_sales_date_idx ON hotmart_sales (COALESCE(approved_date, order_date));
CREATE INDEX hotmart_sales_product_idx ON hotmart_sales (product_id);
CREATE INDEX hotmart_sales_buyer_idx ON hotmart_sales (buyer_key);

CREATE TABLE sales_imports (
  id           UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  source       TEXT NOT NULL DEFAULT 'hotmart',
  date_from    DATE NOT NULL,
  date_to      DATE NOT NULL,
  status       TEXT NOT NULL DEFAULT 'running' CHECK (status IN ('running', 'completed', 'failed')),
  fetched      INTEGER NOT NULL DEFAULT 0,
  inserted     INTEGER NOT NULL DEFAULT 0,
  updated      INTEGER NOT NULL DEFAULT 0,
  requests     INTEGER NOT NULL DEFAULT 0,
  error        TEXT,
  created_by   UUID REFERENCES users(id) ON DELETE SET NULL,
  started_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  finished_at  TIMESTAMPTZ
);

-- Ligação de um curso/eBook do catálogo ao produto correspondente na Hotmart.
ALTER TABLE catalog_items ADD COLUMN hotmart_product_id BIGINT;
CREATE UNIQUE INDEX catalog_items_hotmart_idx ON catalog_items (hotmart_product_id) WHERE hotmart_product_id IS NOT NULL;
