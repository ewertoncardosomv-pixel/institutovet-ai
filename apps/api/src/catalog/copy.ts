/**
 * Textos de divulgação de cursos e eBooks, gerados SÓ a partir dos dados cadastrados.
 *
 * Regra central: a IA não inventa nada que venda (depoimentos, números de alunos, avaliações,
 * garantias, bônus, descontos, urgência, reconhecimentos). O que faltar vira
 * [INFORMAÇÃO NECESSÁRIA: ...], que bloqueia a aprovação na Central de Conteúdo.
 */
import { VERIFY_MARKER } from '../articles/templates.js';

export type CatalogKind = 'course' | 'ebook';

export interface CatalogItem {
  id: string;
  kind: CatalogKind;
  status: string;
  title: string;
  subtitle: string;
  authors: string;
  summary: string;
  audience: string;
  outcomes: string;
  program: string;
  differentials: string;
  modality: 'online' | 'presencial' | 'hibrido' | null;
  workload_hours: string | number | null;
  start_date: string | Date | null;
  location: string;
  certificate: boolean | null;
  pages: number | null;
  formats: string;
  isbn: string;
  price_cents: number | null;
  price_note: string;
  sales_url: string;
}

type ContentType = 'course_page' | 'ebook_page' | 'social_post' | 'other';

export interface CopyPiece {
  id: string;
  name: string;
  description: string;
  contentType: (kind: CatalogKind) => ContentType;
  titlePrefix: string;
  task: (kind: CatalogKind) => string;
  maxOutputTokens: number;
}

const KIND_NAME: Record<CatalogKind, string> = { course: 'curso', ebook: 'eBook' };
const MODALITY: Record<string, string> = { online: 'online', presencial: 'presencial', hibrido: 'híbrido (online + presencial)' };

export const PIECES: CopyPiece[] = [
  {
    id: 'pagina_vendas',
    name: 'Página de vendas',
    description: 'Texto completo da página do curso/eBook no site.',
    contentType: (k) => (k === 'course' ? 'course_page' : 'ebook_page'),
    titlePrefix: 'Página',
    maxOutputTokens: 5000,
    task: (k) => [
      `Escreva a página de vendas do ${KIND_NAME[k]} em Markdown, com estas seções (pule a seção se não houver dado para ela, sem inventar):`,
      '# Título (pode ser o título cadastrado ou uma variação fiel a ele)',
      '- Abertura: 2 ou 3 frases sobre o problema/necessidade do público e o que o ' + KIND_NAME[k] + ' oferece.',
      '## Para quem é',
      '## O que você vai aprender',
      k === 'course' ? '## Programa' : '## Sumário',
      k === 'course' ? '## Professores' : '## Autores',
      '## Informações práticas (lista com os dados objetivos: ' + (k === 'course' ? 'modalidade, carga horária, data de início, local, certificado' : 'páginas, formatos, ISBN') + ', investimento)',
      '## Chamada final com o link de compra.',
    ].join('\n'),
  },
  {
    id: 'descricao_curta',
    name: 'Descrição curta',
    description: 'Até ~600 caracteres, para catálogo, plataforma de venda ou marketplace.',
    contentType: () => 'other',
    titlePrefix: 'Descrição curta',
    maxOutputTokens: 1200,
    task: (k) => `Escreva uma descrição curta do ${KIND_NAME[k]} com no máximo 600 caracteres (sem título, sem listas), para usar em catálogo ou plataforma de venda. Depois, numa linha separada, uma versão de no máximo 160 caracteres.`,
  },
  {
    id: 'email',
    name: 'E-mail de divulgação',
    description: 'Assunto e corpo para a sua lista de contatos.',
    contentType: () => 'other',
    titlePrefix: 'E-mail',
    maxOutputTokens: 2000,
    task: (k) => `Escreva um e-mail de divulgação do ${KIND_NAME[k]}. Formato: primeira linha "Assunto: ...", segunda linha "Pré-cabeçalho: ...", depois o corpo (até 250 palavras), com uma única chamada para ação apontando para o link de compra. Tom profissional e próximo, sem exageros.`,
  },
  {
    id: 'posts',
    name: 'Posts para redes sociais',
    description: 'Instagram, LinkedIn e mensagem curta para WhatsApp.',
    contentType: () => 'social_post',
    titlePrefix: 'Posts',
    maxOutputTokens: 2500,
    task: (k) => [
      `Escreva 3 textos de divulgação do ${KIND_NAME[k]}, cada um sob um título de nível 2:`,
      '## Instagram — legenda com gancho na primeira linha, até 150 palavras, 3 a 5 hashtags relevantes no final.',
      '## LinkedIn — tom profissional, até 180 palavras, sem hashtags em excesso (no máximo 3).',
      '## WhatsApp — mensagem curta (até 60 palavras) com o link.',
      'Não use emojis em excesso (no máximo 3 por texto).',
    ].join('\n'),
  },
  {
    id: 'faq',
    name: 'Perguntas frequentes',
    description: 'Perguntas e respostas para a página ou para o atendimento.',
    contentType: () => 'other',
    titlePrefix: 'Perguntas frequentes',
    maxOutputTokens: 2500,
    task: (k) => `Escreva de 6 a 10 perguntas frequentes sobre o ${KIND_NAME[k]}, em Markdown (pergunta em negrito, resposta abaixo). Responda SÓ com os dados fornecidos; se uma pergunta comum não puder ser respondida com eles (ex.: formas de pagamento, acesso, prazo, reembolso), escreva a resposta como [INFORMAÇÃO NECESSÁRIA: ...].`,
  },
];

export function getPiece(id: string): CopyPiece | undefined {
  return PIECES.find((p) => p.id === id);
}

export const COPY_SYSTEM = [
  'Você escreve textos de divulgação para o InstitutoVet, instituição brasileira de educação em medicina veterinária (cursos e livros para médicos-veterinários e estudantes). Escreva em português do Brasil.',
  'REGRAS INEGOCIÁVEIS:',
  '1. Use SOMENTE os dados fornecidos na ficha. Não acrescente fatos sobre o curso, o eBook, os autores ou o InstitutoVet.',
  '2. Nunca invente: depoimentos, nomes de alunos, número de alunos ou turmas, notas e avaliações, prêmios, reconhecimentos ou credenciamentos (ex.: MEC), parcerias, garantias, reembolso, bônus, descontos, condições de pagamento, vagas limitadas, prazos ou qualquer urgência.',
  '3. Quando o texto pedir uma informação que não está na ficha, escreva [INFORMAÇÃO NECESSÁRIA: o que falta] no lugar — por exemplo [INFORMAÇÃO NECESSÁRIA: link de compra]. Não use placeholders como "XX" ou "R$ ...".',
  '4. Não prometa resultados (ex.: "você vai dobrar seus atendimentos", "garantia de aprovação"). Fale do conteúdo e do que a pessoa vai estudar.',
  '5. Siga a ética da publicidade veterinária: sem sensacionalismo, sem autopromoção exagerada, sem comparar com concorrentes, sem indicar doses ou condutas clínicas como conselho.',
  '6. Valores e datas: use exatamente como estão na ficha.',
  `7. Depois do texto, numa linha sozinha, escreva exatamente: ${VERIFY_MARKER}`,
  '   e abaixo dela uma lista curta do que precisa ser conferido antes de publicar (cada [INFORMAÇÃO NECESSÁRIA] e qualquer frase que dependa de confirmação).',
].join('\n');

function fmtPrice(cents: number): string {
  return new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' }).format(cents / 100);
}

function fmtDate(d: string | Date): string {
  const iso = typeof d === 'string' ? d.slice(0, 10) : d.toISOString().slice(0, 10);
  const [y, m, day] = iso.split('-');
  return `${day}/${m}/${y}`;
}

/** Ficha do produto como o texto que vai para a IA. Campos vazios aparecem como "não informado". Notas internas nunca vão. */
export function itemSheet(i: CatalogItem): string {
  const v = (s: string | null | undefined) => (s && s.trim() ? s.trim() : 'não informado');
  const lines = [
    `Tipo: ${KIND_NAME[i.kind]}`,
    `Título: ${i.title}`,
    `Subtítulo: ${v(i.subtitle)}`,
    `${i.kind === 'course' ? 'Professores' : 'Autores'}: ${v(i.authors)}`,
    `Resumo: ${v(i.summary)}`,
    `Público: ${v(i.audience)}`,
    `O que a pessoa aprende:\n${v(i.outcomes)}`,
    `${i.kind === 'course' ? 'Programa' : 'Sumário'}:\n${v(i.program)}`,
    `Diferenciais: ${v(i.differentials)}`,
  ];
  if (i.kind === 'course') {
    lines.push(
      `Modalidade: ${i.modality ? MODALITY[i.modality] : 'não informado'}`,
      `Carga horária: ${i.workload_hours ? `${String(i.workload_hours).replace('.', ',').replace(/,0$/, '')} horas` : 'não informado'}`,
      `Data de início: ${i.start_date ? fmtDate(i.start_date) : 'não informado'}`,
      `Local: ${i.modality === 'online' ? 'online' : v(i.location)}`,
      `Certificado: ${i.certificate === null ? 'não informado' : i.certificate ? 'sim' : 'não'}`,
    );
  } else {
    lines.push(`Páginas: ${i.pages ?? 'não informado'}`, `Formatos: ${v(i.formats)}`, `ISBN: ${v(i.isbn)}`);
  }
  lines.push(
    `Investimento: ${i.price_cents === null ? 'não informado' : i.price_cents === 0 ? 'gratuito' : fmtPrice(i.price_cents)}${i.price_note.trim() ? ` (${i.price_note.trim()})` : ''}`,
    `Link de compra/inscrição: ${v(i.sales_url)}`,
  );
  return lines.join('\n');
}

export function copyPrompt(piece: CopyPiece, item: CatalogItem, extra?: string): string {
  return [
    '## Ficha (única fonte de informação)',
    itemSheet(item),
    '',
    '## Tarefa',
    piece.task(item.kind),
    extra?.trim() ? `\n## Orientação adicional do InstitutoVet\n${extra.trim()}\n(Siga a orientação desde que não contrarie as regras.)` : '',
  ].join('\n');
}
