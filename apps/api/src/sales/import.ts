/**
 * Importa vendas da Hotmart para o banco. Grava aos poucos (página a página) e é idempotente:
 * a mesma transação importada de novo só atualiza seus campos (ex.: status que virou REFUNDED).
 */
import { createHmac } from 'node:crypto';
import type { Db } from '../lib/db.js';
import { HotmartClient, type HotmartSale } from '../integrations/hotmart.js';
import { TZ } from '../reports/metrics.js';

/** Código anônimo do comprador: HMAC do e-mail normalizado. Permite contar quem volta a comprar sem guardar o e-mail. */
export function buyerKey(email: string, secret: string): string | null {
  const e = email.trim().toLowerCase();
  return e ? createHmac('sha256', secret).update(`hotmart-buyer:${e}`).digest('hex').slice(0, 32) : null;
}

/** Início do dia `from` e fim do dia `to` no fuso de São Paulo, em ms. */
export async function rangeMs(db: Db, from: string, to: string): Promise<{ startMs: number; endMs: number }> {
  const { rows } = await db.query(
    `SELECT (extract(epoch FROM ($1::date)::timestamp AT TIME ZONE '${TZ}') * 1000)::bigint AS s,
            (extract(epoch FROM ($2::date + 1)::timestamp AT TIME ZONE '${TZ}') * 1000)::bigint - 1 AS e`, [from, to]);
  return { startMs: Number(rows[0].s), endMs: Number(rows[0].e) };
}

export async function saveSales(db: Db, sales: HotmartSale[], secret: string, importId: string): Promise<{ inserted: number; updated: number }> {
  let inserted = 0; let updated = 0;
  for (const s of sales) {
    const { rows } = await db.query(
      `INSERT INTO hotmart_sales (transaction, product_id, product_name, status, order_date, approved_date, price_value, currency, hotmart_fee,
                                  payment_type, installments, is_subscription, recurrency_number, offer_code, source, source_sck, commission_as,
                                  buyer_key, first_import_id)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19)
       ON CONFLICT (transaction) DO UPDATE SET
         product_id = EXCLUDED.product_id, product_name = EXCLUDED.product_name, status = EXCLUDED.status,
         order_date = EXCLUDED.order_date, approved_date = EXCLUDED.approved_date, price_value = EXCLUDED.price_value,
         currency = EXCLUDED.currency, hotmart_fee = EXCLUDED.hotmart_fee, payment_type = EXCLUDED.payment_type,
         installments = EXCLUDED.installments, is_subscription = EXCLUDED.is_subscription, recurrency_number = EXCLUDED.recurrency_number,
         offer_code = EXCLUDED.offer_code, source = EXCLUDED.source, source_sck = EXCLUDED.source_sck, commission_as = EXCLUDED.commission_as,
         buyer_key = COALESCE(EXCLUDED.buyer_key, hotmart_sales.buyer_key), updated_at = now()
       RETURNING (xmax = 0) AS inserted`,
      [s.transaction, s.productId, s.productName, s.status, s.orderDate, s.approvedDate, s.priceValue, s.currency, s.hotmartFee,
        s.paymentType, s.installments, s.isSubscription, s.recurrencyNumber, s.offerCode, s.source, s.sourceSck, s.commissionAs,
        buyerKey(s.buyerEmail, secret), importId],
    );
    if (rows[0]?.inserted) inserted++; else updated++;
  }
  return { inserted, updated };
}

export async function runImport(db: Db, client: HotmartClient, importId: string, from: string, to: string, secret: string): Promise<void> {
  let inserted = 0; let updated = 0;
  try {
    const range = await rangeMs(db, from, to);
    const r = await client.salesHistory(range, async (page) => {
      const res = await saveSales(db, page, secret, importId);
      inserted += res.inserted; updated += res.updated;
      await db.query('UPDATE sales_imports SET fetched = fetched + $2, inserted = $3, updated = $4 WHERE id = $1', [importId, page.length, inserted, updated]);
    });
    await db.query(
      `UPDATE sales_imports SET status = 'completed', fetched = $2, inserted = $3, updated = $4, requests = $5, finished_at = now(),
              error = CASE WHEN $6::int > 0 THEN $6 || ' item(ns) sem número de transação foram ignorados.' ELSE NULL END
        WHERE id = $1`, [importId, r.fetched, inserted, updated, r.requests, r.skipped]);
  } catch (err) {
    await db.query(`UPDATE sales_imports SET status = 'failed', error = $2, inserted = $3, updated = $4, finished_at = now() WHERE id = $1`,
      [importId, (err as Error).message.slice(0, 1000), inserted, updated]);
  }
}
