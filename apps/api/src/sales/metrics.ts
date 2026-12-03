/**
 * Inteligência comercial: indicadores calculados SÓ das vendas importadas da Hotmart (datas no fuso de São Paulo).
 * A data de cada venda é a de aprovação; sem aprovação, a do pedido.
 * "Pagas" = APPROVED e COMPLETE (situação atual da transação). Valores são o preço pago pelo comprador (bruto);
 * o valor líquido do produtor depende também de comissões de afiliados/coprodutores, que esta leitura não traz.
 */
import type { Db } from '../lib/db.js';
import { TZ, type Period } from '../reports/metrics.js';

export const PAID = ['APPROVED', 'COMPLETE'];
export const REFUNDED = ['REFUNDED', 'PARTIALLY_REFUNDED', 'CHARGEBACK'];
export const PENDING = ['WAITING_PAYMENT', 'PRINTED_BILLET', 'PROCESSING_TRANSACTION', 'UNDER_ANALISYS', 'PRE_ORDER', 'OVERDUE'];
export const LOST = ['CANCELLED', 'EXPIRED', 'NO_FUNDS', 'BLOCKED', 'PROTESTED', 'STARTED'];

const DATE = 'COALESCE(s.approved_date, s.order_date)';
const inPeriod = `${DATE} >= ($1::date)::timestamp AT TIME ZONE '${TZ}' AND ${DATE} < ($2::date + 1)::timestamp AT TIME ZONE '${TZ}'`;
const n = (v: unknown) => (v === null || v === undefined ? 0 : Number(v));
const money = (v: unknown) => Math.round(n(v) * 100) / 100;

export interface SalesMetrics {
  period: Period;
  hasData: boolean;                       // há alguma venda importada (em qualquer data)
  currency: string;                       // moeda principal do período ('' se não houver vendas pagas)
  otherCurrencies: { currency: string; paid: number; revenue: number }[];
  headline: {
    paid: number; revenue: number; avgTicket: number | null; hotmartFees: number;
    refunded: number; refundRate: number | null; pending: number; lost: number;
    buyers: number; returningBuyers: number; subscriptionPayments: number;
  };
  byStatus: { status: string; n: number }[];
  byProduct: { productId: number | null; name: string; catalogItemId: string | null; catalogTitle: string | null; paid: number; revenue: number; refunded: number; refundRate: number | null }[];
  byMonth: { month: string; paid: number; revenue: number }[];
  byPayment: { paymentType: string; paid: number; revenue: number; avgInstallments: number | null }[];
  bySource: { source: string; paid: number; revenue: number }[];
}

export async function computeSalesMetrics(db: Db, period: Period): Promise<SalesMetrics> {
  const p = [period.from, period.to];
  const any = await db.query('SELECT EXISTS (SELECT 1 FROM hotmart_sales) AS e');
  const cur = await db.query(
    `SELECT currency, count(*)::int AS paid, sum(price_value) AS revenue FROM hotmart_sales s
      WHERE ${inPeriod} AND status = ANY($3) GROUP BY currency ORDER BY count(*) DESC, currency`, [...p, PAID]);
  const currency: string = cur.rows[0]?.currency ?? '';
  const otherCurrencies = cur.rows.slice(1).map((r) => ({ currency: r.currency || '(sem moeda)', paid: r.paid, revenue: money(r.revenue) }));
  const q = (sql: string, extra: unknown[] = []) => db.query(sql, [...p, PAID, currency, ...extra]);

  const [head, statuses, products, months, payments, sources] = await Promise.all([
    q(`SELECT count(*) FILTER (WHERE status = ANY($3) AND currency = $4)::int AS paid,
              sum(price_value) FILTER (WHERE status = ANY($3) AND currency = $4) AS revenue,
              sum(hotmart_fee) FILTER (WHERE status = ANY($3) AND currency = $4) AS fees,
              count(*) FILTER (WHERE status = ANY($5))::int AS refunded,
              count(*) FILTER (WHERE status = ANY($6))::int AS pending,
              count(*) FILTER (WHERE status = ANY($7))::int AS lost,
              count(DISTINCT buyer_key) FILTER (WHERE status = ANY($3))::int AS buyers,
              count(*) FILTER (WHERE status = ANY($3) AND is_subscription)::int AS subs
         FROM hotmart_sales s WHERE ${inPeriod}`, [REFUNDED, PENDING, LOST]),
    db.query(`SELECT status, count(*)::int AS n FROM hotmart_sales s WHERE ${inPeriod} GROUP BY status ORDER BY n DESC`, p),
    q(`SELECT s.product_id, max(s.product_name) AS name, c.id AS catalog_id, c.title AS catalog_title,
              count(*) FILTER (WHERE s.status = ANY($3) AND s.currency = $4)::int AS paid,
              sum(s.price_value) FILTER (WHERE s.status = ANY($3) AND s.currency = $4) AS revenue,
              count(*) FILTER (WHERE s.status = ANY($5))::int AS refunded
         FROM hotmart_sales s LEFT JOIN catalog_items c ON c.hotmart_product_id = s.product_id
        WHERE ${inPeriod} GROUP BY s.product_id, c.id, c.title
       HAVING count(*) FILTER (WHERE s.status = ANY($3) OR s.status = ANY($5)) > 0
        ORDER BY revenue DESC NULLS LAST, paid DESC`, [REFUNDED]),
    q(`SELECT to_char(${DATE} AT TIME ZONE '${TZ}', 'YYYY-MM') AS month, count(*)::int AS paid, sum(price_value) AS revenue
         FROM hotmart_sales s WHERE ${inPeriod} AND status = ANY($3) AND currency = $4 GROUP BY 1 ORDER BY 1`),
    q(`SELECT NULLIF(payment_type, '') AS payment_type, count(*)::int AS paid, sum(price_value) AS revenue, avg(installments) AS inst
         FROM hotmart_sales s WHERE ${inPeriod} AND status = ANY($3) AND currency = $4 GROUP BY 1 ORDER BY revenue DESC NULLS LAST`),
    q(`SELECT COALESCE(NULLIF(source_sck, ''), NULLIF(source, '')) AS source, count(*)::int AS paid, sum(price_value) AS revenue
         FROM hotmart_sales s WHERE ${inPeriod} AND status = ANY($3) AND currency = $4 GROUP BY 1 ORDER BY revenue DESC NULLS LAST LIMIT 30`),
  ]);
  // Clientes que já tinham comprado antes do início do período (compra paga anterior).
  const returning = await db.query(
    `SELECT count(DISTINCT s.buyer_key)::int AS n FROM hotmart_sales s
      WHERE ${inPeriod} AND s.status = ANY($3) AND s.buyer_key IS NOT NULL
        AND EXISTS (SELECT 1 FROM hotmart_sales o WHERE o.buyer_key = s.buyer_key AND o.status = ANY($3)
                     AND COALESCE(o.approved_date, o.order_date) < ($1::date)::timestamp AT TIME ZONE '${TZ}')`, [...p, PAID]);

  const h = head.rows[0] ?? {};
  const paid = n(h.paid);
  const revenue = money(h.revenue);
  const refunded = n(h.refunded);
  const rate = (r: number, base: number) => (base > 0 ? Math.round((r / base) * 1000) / 10 : null);
  return {
    period, hasData: !!any.rows[0]?.e, currency, otherCurrencies,
    headline: {
      paid, revenue, avgTicket: paid ? money(revenue / paid) : null, hotmartFees: money(h.fees),
      refunded, refundRate: rate(refunded, paid + refunded), pending: n(h.pending), lost: n(h.lost),
      buyers: n(h.buyers), returningBuyers: n(returning.rows[0]?.n), subscriptionPayments: n(h.subs),
    },
    byStatus: statuses.rows.map((r) => ({ status: r.status, n: r.n })),
    byProduct: products.rows.map((r) => ({
      productId: r.product_id === null ? null : Number(r.product_id), name: r.name || '(sem nome)', catalogItemId: r.catalog_id, catalogTitle: r.catalog_title,
      paid: r.paid, revenue: money(r.revenue), refunded: r.refunded, refundRate: rate(r.refunded, r.paid + r.refunded),
    })),
    byMonth: months.rows.map((r) => ({ month: r.month, paid: r.paid, revenue: money(r.revenue) })),
    byPayment: payments.rows.map((r) => ({ paymentType: r.payment_type ?? '(não informado)', paid: r.paid, revenue: money(r.revenue), avgInstallments: r.inst === null ? null : Math.round(Number(r.inst) * 10) / 10 })),
    bySource: sources.rows.map((r) => ({ source: r.source ?? '(sem origem informada)', paid: r.paid, revenue: money(r.revenue) })),
  };
}

export const SALES_SUMMARY_SYSTEM = [
  'Você é analista comercial do InstitutoVet (cursos e livros de medicina veterinária vendidos pela Hotmart).',
  'Escreva em português do Brasil uma análise comercial curta (até 350 palavras) a partir SÓ dos números em JSON recebidos.',
  'Regras: não invente números, causas ou dados de mercado; quando algo não puder ser explicado pelos dados, diga que precisa ser investigado.',
  'Compare com o período anterior quando houver dados. Valores são brutos (preço pago pelo comprador), sem comissões de afiliados.',
  'Estrutura: 1) Resumo em 2 frases; 2) Destaques (produtos, origem das vendas, formas de pagamento); 3) Alertas (reembolsos, pendências, quedas);',
  '4) Até 3 ações recomendadas, cada uma ligada a um número do relatório.',
  'Se não houver vendas no período, diga isso claramente e não faça recomendações de venda.',
].join('\n');
