/**
 * Funil de matrículas. Dados pessoais: só quem tem `leads.view` vê; a auditoria registra ações sem
 * nome/telefone/e-mail; exportação e anonimização exigem `leads.privacy`.
 */
import type { FastifyPluginAsync } from 'fastify';
import { z } from 'zod';
import type { AppDeps } from '../server.js';
import type { Db } from '../lib/db.js';
import { audit } from '../lib/audit.js';
import { isoDate } from '../lib/dates.js';
import { countPendingMarkers } from '../lib/markers.js';
import { runSingleRequest } from '../ai/single.js';
import { loadCatalogItem } from './catalog.js';
import { TZ } from '../reports/metrics.js';
import { MESSAGE_SYSTEM, SOURCE_LABEL, OPEN_STAGES, SOURCES, STAGES, messagePrompt, normalizeEmail, normalizePhone, type Stage } from '../leads/rules.js';

const LEAD_COLUMNS = `l.id, l.name, l.phone, l.email, l.catalog_item_id, c.title AS catalog_title, c.kind AS catalog_kind, l.interest,
  l.stage, l.lost_reason, l.source, l.utm_source, l.utm_medium, l.utm_campaign, l.notes, l.owner_id, o.name AS owner_name,
  l.next_action, l.next_action_at::text AS next_action_at, l.last_contact_at, l.consent_marketing, l.consent_at, l.consent_source,
  l.do_not_contact, l.hotmart_transaction, l.won_at, l.lost_at, l.anonymized_at, l.version, l.created_at, l.updated_at`;
const FROM = `FROM leads l LEFT JOIN catalog_items c ON c.id = l.catalog_item_id LEFT JOIN users o ON o.id = l.owner_id`;

const txt = (max: number) => z.string().trim().max(max, `Texto longo demais (máximo ${max} caracteres).`);
const editable = z.object({
  name: z.string().trim().min(2, 'Informe o nome.').max(200),
  phone: txt(40).default(''),
  email: z.union([z.literal(''), z.string().trim().email('E-mail inválido.').max(254)]).default(''),
  catalog_item_id: z.string().uuid().nullable().default(null),
  interest: txt(500).default(''),
  source: z.enum(SOURCES).default('manual'),
  utm_source: txt(200).default(''),
  utm_medium: txt(200).default(''),
  utm_campaign: txt(200).default(''),
  notes: txt(5000).default(''),
  owner_id: z.string().uuid().nullable().default(null),
  next_action: txt(500).default(''),
  next_action_at: isoDate.nullable().default(null),
  consent_marketing: z.boolean().default(false),
  consent_source: txt(300).default(''),
});

class LeadError extends Error { constructor(public status: number, message: string, public extra: Record<string, unknown> = {}) { super(message); } }

/** Valida e normaliza contato; devolve campos prontos para gravar. */
function contact(body: { phone?: string; email?: string }) {
  const out: { phone?: string | null; email?: string | null } = {};
  if (body.phone !== undefined) {
    const p = normalizePhone(body.phone);
    if (body.phone.trim() && !p) throw new LeadError(400, 'Telefone inválido. Use DDD + número, por exemplo (48) 99999-0000.');
    out.phone = p;
  }
  if (body.email !== undefined) out.email = normalizeEmail(body.email);
  return out;
}

async function findDuplicate(db: Db, phone: string | null | undefined, email: string | null | undefined, exceptId?: string) {
  if (!phone && !email) return null;
  const { rows } = await db.query(
    `SELECT id FROM leads WHERE anonymized_at IS NULL AND ($3::uuid IS NULL OR id <> $3)
        AND ((phone IS NOT NULL AND phone = $1) OR (email IS NOT NULL AND email = $2)) LIMIT 1`, [phone ?? null, email ?? null, exceptId ?? null]);
  return rows[0]?.id as string | undefined ?? null;
}

async function loadLead(db: Db, id: string) {
  const { rows } = await db.query(`SELECT ${LEAD_COLUMNS} ${FROM} WHERE l.id = $1`, [id]);
  return rows[0] ?? null;
}

const event = (db: Db, leadId: string, kind: string, userId: string | null, extra: { from?: string | null; to?: string | null; text?: string } = {}) =>
  db.query('INSERT INTO lead_events (lead_id, kind, from_stage, to_stage, text, created_by) VALUES ($1, $2, $3, $4, $5, $6)',
    [leadId, kind, extra.from ?? null, extra.to ?? null, extra.text ?? '', userId]);

export const leadsRoutes = (deps: AppDeps): FastifyPluginAsync => async (app) => {
  const { db, providers } = deps;
  const view = { preHandler: app.requirePermission('leads.view') };
  const edit = { preHandler: [app.requirePermission('leads.view'), app.requirePermission('leads.edit')] };
  const privacy = { preHandler: [app.requirePermission('leads.view'), app.requirePermission('leads.privacy')] };

  app.setErrorHandler((err, _req, reply) => {
    if (err instanceof LeadError) return reply.code(err.status).send({ error: err.message, ...err.extra });
    if ((err as { code?: string }).code === '23505') return reply.code(409).send({ error: 'Já existe um interessado com este telefone ou e-mail.' });
    throw err;
  });

  app.get('/', view, async (req) => {
    const q = z.object({
      stage: z.enum(STAGES).optional(), item: z.string().uuid().optional(), owner: z.string().uuid().optional(),
      search: z.string().trim().max(100).optional(), source: z.enum(SOURCES).optional(),
    }).parse(req.query);
    const where = ['l.anonymized_at IS NULL'];
    const params: unknown[] = [];
    const add = (sql: string, v: unknown) => { params.push(v); where.push(sql.replace('?', `$${params.length}`)); };
    if (q.stage) add('l.stage = ?', q.stage);
    if (q.item) add('l.catalog_item_id = ?', q.item);
    if (q.owner) add('l.owner_id = ?', q.owner);
    if (q.source) add('l.source = ?', q.source);
    if (q.search) {
      const digits = q.search.replace(/\D/g, '');
      params.push(`%${q.search.toLowerCase()}%`);
      const i = params.length;
      const phoneSql = digits.length >= 4 ? (params.push(`%${digits}%`), ` OR l.phone LIKE $${params.length}`) : '';
      where.push(`(lower(l.name) LIKE $${i} OR l.email LIKE $${i} OR lower(l.interest) LIKE $${i}${phoneSql})`);
    }
    const { rows } = await db.query(`SELECT ${LEAD_COLUMNS} ${FROM} WHERE ${where.join(' AND ')}
      ORDER BY (l.next_action_at IS NULL), l.next_action_at, l.updated_at DESC LIMIT 500`, params);
    const today = await db.query(`SELECT (now() AT TIME ZONE '${TZ}')::date::text AS d`);
    return { leads: rows, today: today.rows[0].d };
  });

  /** Indicadores do funil por período de criação do interessado. */
  app.get('/metrics', view, async (req) => {
    const p = z.object({ from: isoDate, to: isoDate }).parse(req.query);
    const period = `l.created_at >= ($1::date)::timestamp AT TIME ZONE '${TZ}' AND l.created_at < ($2::date + 1)::timestamp AT TIME ZONE '${TZ}'`;
    const [stages, byItem, bySource, overdue] = await Promise.all([
      db.query(`SELECT stage, count(*)::int AS n FROM leads l WHERE ${period} GROUP BY stage`, [p.from, p.to]),
      // Sem item do catálogo, agrupa pelo interesse digitado (sem diferenciar maiúsculas); nunca mistura interesses diferentes.
      db.query(`SELECT l.catalog_item_id, COALESCE(c.title, NULLIF(min(l.interest), ''), '(interesse não informado)') AS title, (c.id IS NULL) AS free_text,
                       count(*)::int AS total, count(*) FILTER (WHERE l.stage = 'matriculado')::int AS won,
                       count(*) FILTER (WHERE l.stage = 'perdido')::int AS lost
                  FROM leads l LEFT JOIN catalog_items c ON c.id = l.catalog_item_id WHERE ${period}
                 GROUP BY l.catalog_item_id, c.id, c.title, CASE WHEN c.id IS NULL THEN lower(trim(l.interest)) END
                 ORDER BY total DESC LIMIT 30`, [p.from, p.to]),
      db.query(`SELECT source, count(*)::int AS total, count(*) FILTER (WHERE stage = 'matriculado')::int AS won,
                       count(*) FILTER (WHERE stage = 'perdido')::int AS lost
                  FROM leads l WHERE ${period} GROUP BY source ORDER BY total DESC`, [p.from, p.to]),
      db.query(`SELECT count(*)::int AS n FROM leads WHERE anonymized_at IS NULL AND stage = ANY($1)
                  AND next_action_at < (now() AT TIME ZONE '${TZ}')::date`, [OPEN_STAGES]),
    ]);
    const rate = (won: number, lost: number) => (won + lost > 0 ? Math.round((won / (won + lost)) * 1000) / 10 : null);
    const byStage = Object.fromEntries(STAGES.map((s) => [s, stages.rows.find((r) => r.stage === s)?.n ?? 0]));
    const won = byStage.matriculado as number; const lost = byStage.perdido as number;
    return {
      period: p, byStage, total: stages.rows.reduce((a, r) => a + r.n, 0), conversionRate: rate(won, lost), overdueActions: overdue.rows[0].n,
      byItem: byItem.rows.map((r) => ({ ...r, conversionRate: rate(r.won, r.lost) })),
      bySource: bySource.rows.map((r) => ({ ...r, conversionRate: rate(r.won, r.lost) })),
    };
  });

  app.post('/', edit, async (req, reply) => {
    const b = editable.parse(req.body);
    const c = contact(b);
    if (!c.phone && !c.email) throw new LeadError(400, 'Informe ao menos um contato: telefone ou e-mail.');
    const dup = await findDuplicate(db, c.phone, c.email);
    if (dup) throw new LeadError(409, 'Já existe um interessado com este telefone ou e-mail.', { existingId: dup });
    if (b.consent_marketing && !b.consent_source) throw new LeadError(400, 'Informe como a pessoa autorizou receber divulgação (ex.: "pediu pelo WhatsApp em 17/11").');
    const me = req.currentUser!;
    const { rows } = await db.query(
      `INSERT INTO leads (name, phone, email, catalog_item_id, interest, source, utm_source, utm_medium, utm_campaign, notes, owner_id,
                          next_action, next_action_at, consent_marketing, consent_at, consent_source, created_by)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14, CASE WHEN $14 THEN now() END, $15, $16) RETURNING id`,
      [b.name, c.phone, c.email, b.catalog_item_id, b.interest, b.source, b.utm_source, b.utm_medium, b.utm_campaign, b.notes,
        b.owner_id ?? me.id, b.next_action, b.next_action_at, b.consent_marketing, b.consent_source, me.id]);
    const id = rows[0].id;
    await event(db, id, 'created', me.id, { to: 'novo', text: `Origem: ${SOURCE_LABEL[b.source]}` });
    if (b.consent_marketing) await event(db, id, 'consent', me.id, { text: `Autorizou divulgação: ${b.consent_source}` });
    await audit(db, { userId: me.id, action: 'lead.created', entity: 'leads', entityId: id, ip: req.ip, details: { source: b.source } });
    return reply.code(201).send({ lead: await loadLead(db, id) });
  });

  app.get('/:id', view, async (req, reply) => {
    const { id } = z.object({ id: z.string().uuid() }).parse(req.params);
    const lead = await loadLead(db, id);
    if (!lead) return reply.code(404).send({ error: 'Interessado não encontrado.' });
    const events = await db.query(`SELECT e.*, u.name AS created_by_name FROM lead_events e LEFT JOIN users u ON u.id = e.created_by
                                    WHERE e.lead_id = $1 ORDER BY e.created_at DESC LIMIT 200`, [id]);
    return { lead, events: events.rows };
  });

  app.patch('/:id', edit, async (req, reply) => {
    const { id } = z.object({ id: z.string().uuid() }).parse(req.params);
    const body = (req.body ?? {}) as Record<string, unknown>;
    const { version } = z.object({ version: z.number().int() }).parse(body);
    const parsed = editable.partial().parse(body);
    const sent = Object.keys(parsed).filter((k) => k in body) as (keyof typeof parsed)[];
    const cur = await loadLead(db, id);
    if (!cur) return reply.code(404).send({ error: 'Interessado não encontrado.' });
    if (cur.anonymized_at) return reply.code(409).send({ error: 'Este cadastro foi anonimizado e não pode ser editado.' });
    if (cur.version !== version) return reply.code(409).send({ error: 'Outra pessoa alterou este cadastro. Recarregue a página.' });
    const c = contact({ phone: 'phone' in body ? parsed.phone : undefined, email: 'email' in body ? parsed.email : undefined });
    const phone = 'phone' in c ? c.phone : cur.phone; const email = 'email' in c ? c.email : cur.email;
    if (!phone && !email) throw new LeadError(400, 'Mantenha ao menos um contato: telefone ou e-mail.');
    const dup = await findDuplicate(db, phone, email, id);
    if (dup) throw new LeadError(409, 'Já existe outro interessado com este telefone ou e-mail.', { existingId: dup });
    const sets: string[] = []; const params: unknown[] = [];
    const set = (col: string, v: unknown) => { params.push(v); sets.push(`${col} = $${params.length}`); };
    for (const k of sent) {
      if (k === 'phone') set('phone', phone);
      else if (k === 'email') set('email', email);
      else if (k === 'consent_marketing') {
        if (parsed.consent_marketing && !(parsed.consent_source ?? cur.consent_source)) throw new LeadError(400, 'Informe como a pessoa autorizou receber divulgação.');
        set('consent_marketing', parsed.consent_marketing);
        sets.push(parsed.consent_marketing ? 'consent_at = COALESCE(consent_at, now())' : 'consent_at = NULL');
      } else set(k, parsed[k]);
    }
    if (!sets.length) return { lead: cur };
    params.push(id, version);
    await db.query(`UPDATE leads SET ${sets.join(', ')}, version = version + 1, updated_at = now() WHERE id = $${params.length - 1} AND version = $${params.length}`, params);
    const me = req.currentUser!;
    if (sent.includes('consent_marketing') && parsed.consent_marketing !== cur.consent_marketing) {
      await event(db, id, 'consent', me.id, { text: parsed.consent_marketing ? `Autorizou divulgação: ${parsed.consent_source ?? cur.consent_source}` : 'Retirou a autorização de divulgação.' });
    }
    if (sent.includes('notes') && parsed.notes !== cur.notes) await event(db, id, 'note', me.id, { text: 'Anotações atualizadas.' });
    await audit(db, { userId: me.id, action: 'lead.updated', entity: 'leads', entityId: id, ip: req.ip, details: { fields: sent } });
    return { lead: await loadLead(db, id) };
  });

  app.post('/:id/stage', edit, async (req, reply) => {
    const { id } = z.object({ id: z.string().uuid() }).parse(req.params);
    const b = z.object({ stage: z.enum(STAGES), lostReason: txt(500).default(''), note: txt(2000).default('') }).parse(req.body);
    const cur = await loadLead(db, id);
    if (!cur) return reply.code(404).send({ error: 'Interessado não encontrado.' });
    if (cur.anonymized_at) return reply.code(409).send({ error: 'Este cadastro foi anonimizado.' });
    if (cur.stage === b.stage) return { lead: cur };
    if (b.stage === 'perdido' && !b.lostReason) return reply.code(400).send({ error: 'Informe o motivo da perda (ex.: preço, data, escolheu outro curso). Isso ajuda a entender o funil.' });
    await db.query(
      `UPDATE leads SET stage = $2, lost_reason = CASE WHEN $2 = 'perdido' THEN $3 ELSE '' END,
              won_at = CASE WHEN $2 = 'matriculado' THEN now() ELSE NULL END, lost_at = CASE WHEN $2 = 'perdido' THEN now() ELSE NULL END,
              version = version + 1, updated_at = now() WHERE id = $1`, [id, b.stage, b.lostReason]);
    const me = req.currentUser!;
    await event(db, id, 'stage', me.id, { from: cur.stage, to: b.stage, text: [b.stage === 'perdido' ? `Motivo: ${b.lostReason}` : '', b.note].filter(Boolean).join(' · ') });
    await audit(db, { userId: me.id, action: 'lead.stage_changed', entity: 'leads', entityId: id, ip: req.ip, details: { from: cur.stage, to: b.stage } });
    return { lead: await loadLead(db, id) };
  });

  /** Registra um contato feito (ligação, mensagem, e-mail) ou uma anotação no histórico. */
  app.post('/:id/events', edit, async (req, reply) => {
    const { id } = z.object({ id: z.string().uuid() }).parse(req.params);
    const b = z.object({ kind: z.enum(['note', 'contact']), text: z.string().trim().min(1, 'Escreva o registro.').max(4000) }).parse(req.body);
    const cur = await loadLead(db, id);
    if (!cur) return reply.code(404).send({ error: 'Interessado não encontrado.' });
    if (cur.anonymized_at) return reply.code(409).send({ error: 'Este cadastro foi anonimizado.' });
    await event(db, id, b.kind, req.currentUser!.id, { text: b.text });
    if (b.kind === 'contact') {
      await db.query(`UPDATE leads SET last_contact_at = now(), updated_at = now(),
                      stage = CASE WHEN stage = 'novo' THEN 'contato' ELSE stage END, version = version + 1 WHERE id = $1`, [id]);
      if (cur.stage === 'novo') await event(db, id, 'stage', req.currentUser!.id, { from: 'novo', to: 'contato', text: 'Primeiro contato registrado.' });
    }
    return { lead: await loadLead(db, id) };
  });

  /** Liga o interessado a uma venda importada da Hotmart e marca como matriculado. */
  app.post('/:id/sale', edit, async (req, reply) => {
    const { id } = z.object({ id: z.string().uuid() }).parse(req.params);
    const { transaction } = z.object({ transaction: z.string().trim().min(3).max(100) }).parse(req.body);
    const cur = await loadLead(db, id);
    if (!cur) return reply.code(404).send({ error: 'Interessado não encontrado.' });
    const sale = await db.query(`SELECT transaction, status, product_name FROM hotmart_sales WHERE transaction = $1`, [transaction]);
    if (!sale.rows[0]) return reply.code(404).send({ error: 'Transação não encontrada nas vendas importadas da Hotmart. Importe o período da venda em Inteligência comercial.' });
    const used = await db.query('SELECT id FROM leads WHERE hotmart_transaction = $1 AND id <> $2', [transaction, id]);
    if (used.rowCount) return reply.code(409).send({ error: 'Esta venda já está ligada a outro interessado.' });
    await db.query(`UPDATE leads SET hotmart_transaction = $2, stage = 'matriculado', won_at = COALESCE(won_at, now()), lost_at = NULL, lost_reason = '',
                    version = version + 1, updated_at = now() WHERE id = $1`, [id, transaction]);
    const me = req.currentUser!;
    await event(db, id, 'sale_linked', me.id, { from: cur.stage, to: 'matriculado', text: `Venda Hotmart ${transaction} (${sale.rows[0].product_name}, ${sale.rows[0].status})` });
    await audit(db, { userId: me.id, action: 'lead.sale_linked', entity: 'leads', entityId: id, ip: req.ip, details: { transaction } });
    return { lead: await loadLead(db, id) };
  });

  /** Sugestão de mensagem pela IA, a partir da ficha do curso e do histórico. Nada é enviado: a pessoa revisa e envia. */
  app.post('/:id/suggest', { preHandler: [app.requirePermission('leads.view'), app.requirePermission('ai.use')] }, async (req, reply) => {
    const { id } = z.object({ id: z.string().uuid() }).parse(req.params);
    const b = z.object({ provider: z.string(), goal: txt(500).default('') }).parse(req.body);
    const lead = await loadLead(db, id);
    if (!lead) return reply.code(404).send({ error: 'Interessado não encontrado.' });
    if (lead.anonymized_at) return reply.code(409).send({ error: 'Este cadastro foi anonimizado.' });
    if (lead.do_not_contact) return reply.code(409).send({ error: 'Esta pessoa pediu para não ser mais contatada.' });
    const provider = providers.get(b.provider);
    if (!provider?.isConfigured()) return reply.code(400).send({ error: 'A IA escolhida não está configurada.' });
    const item = lead.catalog_item_id ? (await loadCatalogItem(db, lead.catalog_item_id)) ?? null : null;
    const ev = await db.query(`SELECT kind, text, to_char(created_at AT TIME ZONE '${TZ}', 'DD/MM/YYYY') AS at FROM lead_events
                                WHERE lead_id = $1 AND kind IN ('note', 'contact', 'stage', 'whatsapp_in', 'whatsapp_out') AND text <> ''
                                ORDER BY created_at DESC LIMIT 12`, [id]);
    const result = await runSingleRequest(db, provider, {
      userId: req.currentUser!.id, title: `Mensagem para interessado (${lead.stage})`, system: MESSAGE_SYSTEM,
      prompt: messagePrompt({ name: lead.name, stage: lead.stage as Stage, item, interest: lead.interest, history: ev.rows.reverse(), goal: b.goal }),
      maxOutputTokens: 800,
    });
    if (result.status === 'failed' || !result.text) return reply.code(502).send({ error: result.error ?? 'A IA não respondeu.', requestId: result.requestId });
    const markers = countPendingMarkers(result.text);
    return { text: result.text.trim(), pending: markers.total, requestId: result.requestId };
  });

  /** LGPD: todos os dados do titular num arquivo. */
  app.get('/:id/export', privacy, async (req, reply) => {
    const { id } = z.object({ id: z.string().uuid() }).parse(req.params);
    const lead = await loadLead(db, id);
    if (!lead) return reply.code(404).send({ error: 'Interessado não encontrado.' });
    const events = await db.query('SELECT kind, from_stage, to_stage, text, created_at FROM lead_events WHERE lead_id = $1 ORDER BY created_at', [id]);
    await audit(db, { userId: req.currentUser!.id, action: 'lead.exported', entity: 'leads', entityId: id, ip: req.ip });
    reply.header('Content-Disposition', `attachment; filename="dados-interessado-${id.slice(0, 8)}.json"`);
    return { exportado_em: new Date().toISOString(), controlador: 'InstitutoVet', dados: lead, historico: events.rows };
  });

  /** LGPD: apaga os dados pessoais e mantém só o que é estatístico (estágio, curso, origem, datas). */
  app.post('/:id/anonymize', privacy, async (req, reply) => {
    const { id } = z.object({ id: z.string().uuid() }).parse(req.params);
    const { reason } = z.object({ reason: z.string().trim().min(5, 'Informe o motivo (ex.: pedido do titular em 17/11).').max(500) }).parse(req.body);
    const cur = await loadLead(db, id);
    if (!cur) return reply.code(404).send({ error: 'Interessado não encontrado.' });
    if (cur.anonymized_at) return reply.code(409).send({ error: 'Já anonimizado.' });
    await db.query(`UPDATE leads SET name = 'Titular anonimizado', phone = NULL, email = NULL, notes = '', interest = '', next_action = '',
                    next_action_at = NULL, consent_source = '', consent_marketing = false, consent_at = NULL, do_not_contact = true,
                    anonymized_at = now(), version = version + 1, updated_at = now() WHERE id = $1`, [id]);
    await db.query(`UPDATE lead_events SET text = '' WHERE lead_id = $1`, [id]);
    // Conversas do WhatsApp desta pessoa: apaga o conteúdo e o número.
    await db.query(`UPDATE wa_messages SET body = '' WHERE conversation_id IN (SELECT id FROM wa_conversations WHERE lead_id = $1)`, [id]);
    await db.query(`UPDATE wa_conversations SET contact_name = '', wa_id = 'anonimizado-' || id WHERE lead_id = $1`, [id]);
    await event(db, id, 'anonymized', req.currentUser!.id, { text: `Motivo: ${reason}` });
    await audit(db, { userId: req.currentUser!.id, action: 'lead.anonymized', entity: 'leads', entityId: id, ip: req.ip });
    return { lead: await loadLead(db, id) };
  });
};
