/**
 * Conector da API oficial da Hotmart (Hotmart Developers).
 * - Autenticação: OAuth 2.0 client_credentials em api-sec-vlc.hotmart.com, com o "Basic" da credencial.
 * - Vendas: developers.hotmart.com/payments/api/v1/sales/history (paginação por cursor).
 * - Teste de conexão (estrutura da resposta, sem valores) e leitura paginada do histórico de vendas.
 * Campos conforme a API (conferidos também na biblioteca pública hotmart-python 1.1.0):
 * product{id,name}, buyer{name,email,ucode}, purchase{transaction, order_date/approved_date (ms), status,
 * price{value,currency_code}, payment{type,method,installments_number}, tracking{source,source_sck},
 * offer{code}, hotmart_fee{total}, is_subscription, recurrency_number, commission_as}; page_info.next_page_token.
 */
import { IntegrationError, describeShape, requestJson, type FetchLike } from './http.js';

/** Todos os status de transação da Hotmart. A importação consulta cada um, para não depender do filtro padrão da API. */
export const HOTMART_STATUSES = [
  'APPROVED', 'COMPLETE', 'REFUNDED', 'PARTIALLY_REFUNDED', 'CHARGEBACK', 'CANCELLED', 'PROTESTED', 'BLOCKED',
  'WAITING_PAYMENT', 'PRINTED_BILLET', 'PROCESSING_TRANSACTION', 'UNDER_ANALISYS', 'PRE_ORDER', 'OVERDUE',
  'EXPIRED', 'NO_FUNDS', 'STARTED',
] as const;

/** Venda normalizada. O e-mail do comprador só existe em memória, para gerar o código anônimo; não é gravado. */
export interface HotmartSale {
  transaction: string; productId: number | null; productName: string; status: string;
  orderDate: Date | null; approvedDate: Date | null; priceValue: number | null; currency: string; hotmartFee: number | null;
  paymentType: string; installments: number | null; isSubscription: boolean | null; recurrencyNumber: number | null;
  offerCode: string; source: string; sourceSck: string; commissionAs: string; buyerEmail: string;
}

const obj = (v: unknown): Record<string, unknown> => (v && typeof v === 'object' && !Array.isArray(v) ? v as Record<string, unknown> : {});
const str = (v: unknown) => (typeof v === 'string' ? v : typeof v === 'number' ? String(v) : '');
const numOrNull = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : typeof v === 'string' && v.trim() && Number.isFinite(Number(v)) ? Number(v) : null);
const msDate = (v: unknown) => { const n = numOrNull(v); return n && n > 0 ? new Date(n) : null; };

export function parseSale(item: unknown): HotmartSale | null {
  const it = obj(item);
  const purchase = obj(it.purchase);
  const transaction = str(purchase.transaction).trim();
  if (!transaction) return null;
  const product = obj(it.product);
  const price = obj(purchase.price);
  const payment = obj(purchase.payment);
  const tracking = obj(purchase.tracking);
  return {
    transaction,
    productId: numOrNull(product.id),
    productName: str(product.name),
    status: str(purchase.status) || 'DESCONHECIDO',
    orderDate: msDate(purchase.order_date),
    approvedDate: msDate(purchase.approved_date),
    priceValue: numOrNull(price.value),
    currency: str(price.currency_code),
    hotmartFee: numOrNull(obj(purchase.hotmart_fee).total),
    paymentType: str(payment.type),
    installments: numOrNull(payment.installments_number),
    isSubscription: typeof purchase.is_subscription === 'boolean' ? purchase.is_subscription : null,
    recurrencyNumber: numOrNull(purchase.recurrency_number),
    offerCode: str(obj(purchase.offer).code),
    source: str(tracking.source),
    sourceSck: str(tracking.source_sck),
    commissionAs: str(purchase.commission_as),
    buyerEmail: str(obj(it.buyer).email).trim().toLowerCase(),
  };
}

export const HOTMART_TOKEN_URL = 'https://api-sec-vlc.hotmart.com/security/oauth/token';
export const HOTMART_API = 'https://developers.hotmart.com';

export interface HotmartCredentials { clientId: string; clientSecret: string; basic: string }

export function hotmartConfigured(c: HotmartCredentials): boolean {
  return !!(c.clientId.trim() && c.clientSecret.trim() && c.basic.trim());
}

export class HotmartClient {
  private token: { value: string; expiresAt: number } | null = null;

  constructor(private creds: HotmartCredentials, private fetchFn: FetchLike = fetch) {}

  async accessToken(): Promise<string> {
    if (this.token && this.token.expiresAt > Date.now() + 60_000) return this.token.value;
    const basic = this.creds.basic.trim().replace(/^Basic\s+/i, '');
    const qs = new URLSearchParams({ grant_type: 'client_credentials', client_id: this.creds.clientId.trim(), client_secret: this.creds.clientSecret.trim() });
    const body = await requestJson(this.fetchFn, 'Hotmart', `${HOTMART_TOKEN_URL}?${qs}`, {
      method: 'POST', headers: { Authorization: `Basic ${basic}`, 'Content-Type': 'application/json' },
    }) as { access_token?: string; expires_in?: number } | null;
    if (!body?.access_token) throw new IntegrationError('Hotmart: a autenticação não devolveu o token de acesso.');
    this.token = { value: body.access_token, expiresAt: Date.now() + (Number(body.expires_in) || 3600) * 1000 };
    return this.token.value;
  }

  async get(path: string, params: Record<string, string | number> = {}): Promise<unknown> {
    const token = await this.accessToken();
    const qs = new URLSearchParams(Object.fromEntries(Object.entries(params).map(([k, v]) => [k, String(v)])));
    return requestJson(this.fetchFn, 'Hotmart', `${HOTMART_API}${path}${qs.size ? `?${qs}` : ''}`, {
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    });
  }

  /** Teste: autentica e lê 1 venda. Devolve só contagens e a estrutura dos campos (nunca nomes, e-mails ou valores). */
  async test(): Promise<{ message: string; details: Record<string, unknown> }> {
    await this.accessToken();
    const sales = await this.get('/payments/api/v1/sales/history', { max_results: 1 }) as Record<string, unknown> | null;
    const items = Array.isArray(sales?.items) ? sales!.items as unknown[] : null;
    const pageInfo = (sales?.page_info ?? null) as Record<string, unknown> | null;
    const total = typeof pageInfo?.total_results === 'number' ? pageInfo.total_results : null;
    return {
      message: items === null
        ? 'Credenciais aceitas, mas a resposta de vendas veio num formato inesperado (veja a estrutura).'
        : `Conectado. ${total !== null ? `A API informa ${total} venda(s) no histórico padrão.` : `Leitura de vendas OK (${items.length} item de amostra).`}`,
      details: { salesShape: describeShape(sales) },
    };
  }

  /**
   * Lê o histórico de vendas de um período (datas em ms), status por status, seguindo a paginação.
   * `onPage` recebe cada página já normalizada (para gravar aos poucos).
   */
  async salesHistory(
    range: { startMs: number; endMs: number },
    onPage: (sales: HotmartSale[]) => Promise<void>,
    opts: { pageSize?: number; maxRequests?: number } = {},
  ): Promise<{ fetched: number; requests: number; skipped: number }> {
    const pageSize = opts.pageSize ?? 100;
    const maxRequests = opts.maxRequests ?? 1500;
    let fetched = 0; let requests = 0; let skipped = 0;
    for (const status of HOTMART_STATUSES) {
      let pageToken: string | undefined;
      const seen = new Set<string>();
      do {
        if (++requests > maxRequests) throw new IntegrationError(`Hotmart: a importação passou de ${maxRequests} consultas. Escolha um período menor.`);
        const params: Record<string, string | number> = { start_date: range.startMs, end_date: range.endMs, transaction_status: status, max_results: pageSize };
        if (pageToken) params.page_token = pageToken;
        const body = obj(await this.get('/payments/api/v1/sales/history', params));
        if (!Array.isArray(body.items)) throw new IntegrationError('Hotmart: a resposta de vendas veio sem a lista "items".');
        const sales: HotmartSale[] = [];
        for (const raw of body.items) { const s = parseSale(raw); if (s) sales.push(s); else skipped++; }
        fetched += sales.length;
        if (sales.length) await onPage(sales);
        const next = str(obj(body.page_info).next_page_token);
        // Proteção contra um cursor que se repete (evita laço infinito).
        pageToken = next && !seen.has(next) ? next : undefined;
        if (next) seen.add(next);
      } while (pageToken);
    }
    return { fetched, requests, skipped };
  }
}
