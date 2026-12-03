/** Regras do funil de matrículas: estágios, normalização de contato e a mensagem sugerida pela IA. */
import { itemSheet, type CatalogItem } from '../catalog/copy.js';

export const STAGES = ['novo', 'contato', 'proposta', 'matriculado', 'perdido'] as const;
export type Stage = (typeof STAGES)[number];
export const OPEN_STAGES: Stage[] = ['novo', 'contato', 'proposta'];
export const SOURCES = ['manual', 'whatsapp', 'site', 'instagram', 'indicacao', 'evento', 'hotmart', 'outro'] as const;
export const SOURCE_LABEL: Record<(typeof SOURCES)[number], string> = {
  manual: 'cadastro manual', whatsapp: 'WhatsApp', site: 'site', instagram: 'Instagram', indicacao: 'indicação', evento: 'evento/congresso', hotmart: 'Hotmart', outro: 'outro',
};

/**
 * Telefone em formato único (+55DDDNÚMERO). Números brasileiros podem vir com ou sem 55, com máscara.
 * Número com "+" e outro código de país é aceito como internacional. Devolve null se não parecer telefone.
 */
export function normalizePhone(raw: string): string | null {
  const s = raw.trim();
  if (!s) return null;
  const digits = s.replace(/\D/g, '');
  if (s.startsWith('+') && !digits.startsWith('55')) return digits.length >= 8 && digits.length <= 15 ? `+${digits}` : null;
  let d = digits.replace(/^0+/, '');
  if (d.length === 10 || d.length === 11) d = `55${d}`;
  if (!d.startsWith('55') || (d.length !== 12 && d.length !== 13)) return null;
  return `+${d}`;
}

export const normalizeEmail = (raw: string) => (raw.trim() ? raw.trim().toLowerCase() : null);

/** Só o primeiro nome vai para a IA (minimização de dados pessoais). */
export const firstName = (name: string) => name.trim().split(/\s+/)[0] ?? '';

export const MESSAGE_SYSTEM = [
  'Você ajuda a equipe do InstitutoVet (cursos, pós-graduações, imersões e livros de medicina veterinária, junto ao Hospital Veterinário Florianópolis) a responder interessados.',
  'Escreva UMA mensagem curta de WhatsApp em português do Brasil, cordial e profissional, de colega para colega (o público são médicos-veterinários e estudantes).',
  'Regras obrigatórias:',
  '- Use SOMENTE as informações da ficha do curso/livro e do histórico recebidos. Não invente preço, datas, vagas, bônus, descontos, depoimentos, garantias nem urgência.',
  '- Se a pergunta da pessoa precisar de uma informação que não está na ficha, escreva [INFORMAÇÃO NECESSÁRIA: o que falta] no lugar.',
  '- Sem pressão de venda. No máximo uma pergunta no fim, para entender o que a pessoa precisa.',
  '- No máximo 600 caracteres. Sem hashtags. No máximo 1 emoji.',
  '- Responda só com o texto da mensagem, sem comentários antes ou depois.',
].join('\n');

const STAGE_GOAL: Record<Stage, string> = {
  novo: 'Primeiro contato: agradecer o interesse e entender o que a pessoa procura.',
  contato: 'Dar continuidade à conversa e esclarecer dúvidas sobre o curso/livro.',
  proposta: 'A pessoa já recebeu a proposta: retomar com cordialidade, sem pressionar, e oferecer ajuda para decidir.',
  matriculado: 'A pessoa já se matriculou: dar boas-vindas e orientar o próximo passo (sem inventar datas).',
  perdido: 'A pessoa não seguiu: fechar a conversa com cordialidade, deixando a porta aberta.',
};

export function messagePrompt(input: {
  name: string; stage: Stage; item: CatalogItem | null; interest: string; history: { kind: string; text: string; at: string }[]; goal?: string;
}): string {
  const parts = [
    `Primeiro nome do interessado: ${firstName(input.name) || '(não informado)'}`,
    `Situação no funil: ${input.stage} — ${STAGE_GOAL[input.stage]}`,
    input.goal?.trim() ? `Pedido da equipe para esta mensagem: ${input.goal.trim()}` : '',
    input.item ? `Ficha do curso/livro de interesse:\n${itemSheet(input.item)}` : `Interesse informado (sem ficha cadastrada): ${input.interest || '(não informado)'}\nComo não há ficha, não cite detalhes do curso: use [INFORMAÇÃO NECESSÁRIA: ...] se precisar.`,
    input.history.length
      ? `Histórico recente (mais antigo primeiro):\n${input.history.map((h) => `- [${h.at}] ${h.kind}: ${h.text}`).join('\n')}`
      : 'Histórico: nenhum contato registrado ainda.',
  ];
  return parts.filter(Boolean).join('\n\n');
}

/**
 * Variações de um número brasileiro de celular: o WhatsApp às vezes identifica números do Brasil
 * sem o nono dígito (ex.: 55 48 9105-6226 em vez de 55 48 99105-6226). Devolve as duas formas, com "+".
 */
export function brazilPhoneVariants(phone: string): string[] {
  const d = phone.replace(/\D/g, '');
  const out = new Set([`+${d}`]);
  if (d.startsWith('55') && d.length === 13 && d[4] === '9') out.add(`+${d.slice(0, 4)}${d.slice(5)}`);
  if (d.startsWith('55') && d.length === 12 && /[6-9]/.test(d[4]!)) out.add(`+${d.slice(0, 4)}9${d.slice(4)}`);
  return [...out];
}
