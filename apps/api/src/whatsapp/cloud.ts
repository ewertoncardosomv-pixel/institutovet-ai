/**
 * WhatsApp Cloud API (oficial da Meta).
 * - Envio: POST https://graph.facebook.com/{versão}/{PHONE_NUMBER_ID}/messages, com token permanente (usuário do sistema).
 * - Webhook: GET com hub.challenge para confirmar; POST assinado em X-Hub-Signature-256 (HMAC-SHA256 do corpo cru com o App Secret).
 * - Fora de 24 h desde a última mensagem da pessoa, só modelos aprovados pela Meta podem ser enviados.
 */
import { createHmac, timingSafeEqual } from 'node:crypto';

export interface WaConfig { token: string; phoneNumberId: string; appSecret: string; verifyToken: string; graphVersion: string }
export const waConfigured = (c: WaConfig) => !!(c.token && c.phoneNumberId && c.appSecret && c.verifyToken);
export const WINDOW_MS = 24 * 60 * 60 * 1000;
export const MAX_TEXT = 4096;

/** Confere a assinatura da Meta em tempo constante. Sem segredo configurado, recusa tudo. */
export function validSignature(raw: Buffer, header: string | undefined, appSecret: string): boolean {
  if (!appSecret || !header?.startsWith('sha256=')) return false;
  const expected = Buffer.from(createHmac('sha256', appSecret).update(raw).digest('hex'), 'utf8');
  const got = Buffer.from(header.slice(7), 'utf8');
  return got.length === expected.length && timingSafeEqual(got, expected);
}

/** Pedido de "parar" (opt-out): a mensagem inteira é só a palavra. */
const OPT_OUT = new Set(['parar', 'pare', 'sair', 'stop', 'cancelar', 'descadastrar', 'nao quero mais', 'não quero mais']);
export const isOptOut = (text: string) => OPT_OUT.has(text.trim().toLowerCase().replace(/[.!]+$/, ''));

export interface InboundMessage { waId: string; profileName: string; messageId: string; timestamp: Date; type: string; text: string }
export interface StatusUpdate { messageId: string; status: string; timestamp: Date; error: string | null }

const obj = (v: unknown): Record<string, unknown> => (v && typeof v === 'object' && !Array.isArray(v) ? v as Record<string, unknown> : {});
const arr = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
const str = (v: unknown) => (typeof v === 'string' ? v : '');
const ts = (v: unknown) => { const n = Number(v); return Number.isFinite(n) && n > 0 ? new Date(n * 1000) : new Date(); };

/** Descrição curta para tipos que não são texto (o conteúdo de mídia não é baixado nesta etapa). */
const TYPE_LABEL: Record<string, string> = {
  image: '[imagem]', audio: '[áudio]', video: '[vídeo]', document: '[documento]', sticker: '[figurinha]', location: '[localização]',
  contacts: '[contato]', reaction: '[reação]', unsupported: '[tipo de mensagem não suportado]',
};

export function parseWebhook(body: unknown, phoneNumberId: string): { messages: InboundMessage[]; statuses: StatusUpdate[]; ignored: number } {
  const messages: InboundMessage[] = []; const statuses: StatusUpdate[] = []; let ignored = 0;
  if (str(obj(body).object) !== 'whatsapp_business_account') return { messages, statuses, ignored: 1 };
  for (const entry of arr(obj(body).entry)) {
    for (const change of arr(obj(entry).changes)) {
      const value = obj(obj(change).value);
      // Só o número configurado: outro número da mesma conta é ignorado.
      if (str(obj(value.metadata).phone_number_id) !== phoneNumberId) { ignored++; continue; }
      const names = new Map(arr(value.contacts).map((c) => [str(obj(c).wa_id), str(obj(obj(c).profile).name)]));
      for (const m of arr(value.messages)) {
        const mm = obj(m);
        const type = str(mm.type) || 'unsupported';
        const waId = str(mm.from).replace(/\D/g, '');
        if (!waId || !str(mm.id)) { ignored++; continue; }
        let text = '';
        if (type === 'text') text = str(obj(mm.text).body);
        else if (type === 'button') text = str(obj(mm.button).text);
        else if (type === 'interactive') text = str(obj(obj(mm.interactive).button_reply).title) || str(obj(obj(mm.interactive).list_reply).title);
        else text = [TYPE_LABEL[type] ?? `[${type}]`, str(obj(mm[type]).caption)].filter(Boolean).join(' ');
        messages.push({ waId, profileName: names.get(waId) ?? '', messageId: str(mm.id), timestamp: ts(mm.timestamp), type, text: text.slice(0, MAX_TEXT) });
      }
      for (const s of arr(value.statuses)) {
        const ss = obj(s);
        if (!str(ss.id)) { ignored++; continue; }
        const err = obj(arr(ss.errors)[0]);
        statuses.push({ messageId: str(ss.id), status: str(ss.status), timestamp: ts(ss.timestamp), error: err.code ? `${err.code}: ${str(err.title) || str(err.message)}` : null });
      }
    }
  }
  return { messages, statuses, ignored };
}

export class WaError extends Error { constructor(message: string, public status = 502) { super(message); } }

export async function sendText(c: WaConfig, to: string, text: string, fetchFn: typeof fetch): Promise<string> {
  const url = `https://graph.facebook.com/${c.graphVersion}/${encodeURIComponent(c.phoneNumberId)}/messages`;
  let res: Response;
  try {
    res = await fetchFn(url, {
      method: 'POST',
      headers: { Authorization: `Bearer ${c.token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ messaging_product: 'whatsapp', recipient_type: 'individual', to, type: 'text', text: { preview_url: false, body: text } }),
      signal: AbortSignal.timeout(20_000),
    });
  } catch (e) {
    throw new WaError(`WhatsApp: não foi possível falar com a Meta (${(e as Error).message}).`);
  }
  const data = obj(await res.json().catch(() => ({})));
  if (!res.ok) {
    const err = obj(data.error);
    const detail = [err.code, str(err.message)].filter(Boolean).join(' ');
    throw new WaError(`WhatsApp recusou o envio (HTTP ${res.status}${detail ? `: ${detail}` : ''}).`, res.status === 401 ? 400 : 502);
  }
  const id = str(obj(arr(data.messages)[0]).id);
  if (!id) throw new WaError('WhatsApp: a resposta da Meta veio sem o número da mensagem.');
  return id;
}

/** Teste de conexão: lê os dados do número (sem enviar nada). */
export async function phoneInfo(c: WaConfig, fetchFn: typeof fetch) {
  const url = `https://graph.facebook.com/${c.graphVersion}/${encodeURIComponent(c.phoneNumberId)}?fields=display_phone_number,verified_name,quality_rating`;
  const res = await fetchFn(url, { headers: { Authorization: `Bearer ${c.token}` }, signal: AbortSignal.timeout(20_000) });
  const data = obj(await res.json().catch(() => ({})));
  if (!res.ok) throw new WaError(`WhatsApp: a Meta respondeu HTTP ${res.status} (${str(obj(data.error).message) || 'sem detalhe'}).`, 400);
  return { number: str(data.display_phone_number), name: str(data.verified_name), quality: str(data.quality_rating) };
}

export const REPLY_SYSTEM = [
  'Você ajuda a equipe do InstitutoVet (cursos, pós-graduações, imersões e livros de medicina veterinária, junto ao Hospital Veterinário Florianópolis) a responder mensagens de WhatsApp.',
  'Escreva a PRÓXIMA resposta para a conversa, em português do Brasil, cordial e profissional, de colega para colega.',
  'Regras obrigatórias:',
  '- Use SOMENTE a ficha do curso/livro e o que está na conversa. Não invente preço, datas, vagas, carga horária, bônus, descontos, garantias nem urgência.',
  '- Se a pessoa perguntar algo que não está na ficha, escreva [INFORMAÇÃO NECESSÁRIA: o que falta] no lugar da resposta.',
  '- Não dê orientação clínica sobre pacientes específicos por mensagem: convide para a consultoria de casos ou para atendimento no hospital.',
  '- Responda ao que a pessoa perguntou por último. No máximo 700 caracteres. No máximo 1 emoji. Sem hashtags.',
  '- Responda só com o texto da mensagem.',
].join('\n');
