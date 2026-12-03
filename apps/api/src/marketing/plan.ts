/**
 * Marketing e redes sociais: planejamento do calendário e texto de cada post.
 *
 * - O PLANEJAMENTO só propõe temas, datas e canais, apoiados no material que já existe no sistema
 *   (cursos/eBooks cadastrados, tendências pesquisadas com fontes, artigos aprovados). Não traz fatos.
 * - O TEXTO de cada post usa como fonte de fatos apenas o material de base ligado ao post.
 */
import { VERIFY_MARKER } from '../articles/templates.js';
import { extractJsonObject } from '../lib/json.js';
import { itemSheet, type CatalogItem } from '../catalog/copy.js';
import type { Trend } from '../trends/research.js';

export const CHANNELS = {
  instagram: 'Instagram',
  facebook: 'Facebook',
  linkedin: 'LinkedIn',
  youtube: 'YouTube',
  tiktok: 'TikTok',
  whatsapp: 'WhatsApp',
  email: 'E-mail',
  blog: 'Blog do site',
  outro: 'Outro',
} as const;
export type Channel = keyof typeof CHANNELS;
export const CHANNEL_IDS = Object.keys(CHANNELS) as Channel[];

const CHANNEL_GUIDE: Record<Channel, string> = {
  instagram: 'Legenda para Instagram: gancho forte na primeira linha, até 150 palavras, parágrafos curtos, 3 a 5 hashtags relevantes no final. Se o formato for carrossel, escreva também o texto de cada lâmina (até 8), sob "## Lâminas".',
  facebook: 'Post para Facebook: até 150 palavras, tom próximo, uma chamada para ação.',
  linkedin: 'Post para LinkedIn: tom profissional, até 200 palavras, primeira linha que faça abrir o "ver mais", no máximo 3 hashtags.',
  youtube: 'Para YouTube: título (até 70 caracteres), descrição (até 150 palavras) e roteiro resumido em tópicos.',
  tiktok: 'Para TikTok: roteiro de vídeo curto (até 60 segundos) com gancho nos 3 primeiros segundos, falas em tópicos e legenda curta.',
  whatsapp: 'Mensagem para WhatsApp: até 70 palavras, direta, com no máximo um link.',
  email: 'E-mail: linha "Assunto: ...", linha "Pré-cabeçalho: ...", corpo de até 250 palavras com uma chamada para ação.',
  blog: 'Texto curto para o blog do site (300 a 500 palavras) em Markdown, com título e subtítulos.',
  outro: 'Texto curto adequado ao formato informado.',
};

export function contentTypeFor(channel: Channel): 'social_post' | 'other' | 'article' {
  if (channel === 'email' || channel === 'outro') return 'other';
  if (channel === 'blog') return 'article';
  return 'social_post';
}

/** Material que o planejamento pode usar, com códigos curtos. */
export interface PlanMaterial {
  catalog: { code: string; id: string; kind: string; title: string; status: string; start_date: string | null }[];
  trends: { code: string; requestId: string; index: number; title: string; evidence: string; report: string }[];
  articles: { code: string; id: string; title: string }[];
}

export interface PlanInput {
  start: string; // YYYY-MM-DD
  end: string;
  channels: { channel: Channel; perWeek: number }[];
  objectives: string;
}

export interface PlannedPost {
  planned_date: string;
  channel: Channel;
  topic: string;
  objective: string;
  format: string;
  angle: string;
  catalog_item_id: string | null;
  trend_request_id: string | null;
  trend_index: number | null;
  article_id: string | null;
}

export function weeksBetween(start: string, end: string): number {
  const days = (Date.parse(`${end}T00:00:00Z`) - Date.parse(`${start}T00:00:00Z`)) / 86_400_000 + 1;
  return Math.max(1, Math.ceil(days / 7));
}

export const PLANNER_SYSTEM = [
  'Você é estrategista de conteúdo do InstitutoVet, instituição brasileira de educação em medicina veterinária (cursos e livros para médicos-veterinários e estudantes). Escreva em português do Brasil.',
  'Sua tarefa é montar um CALENDÁRIO de publicações: só temas, datas, canais, objetivos e abordagens. Você não escreve os posts.',
  'REGRAS:',
  '1. Apoie cada post, sempre que possível, em um item do material disponível, indicando o código (C = curso/eBook, T = tendência pesquisada, A = artigo aprovado). Use null quando o post não depender de nenhum material.',
  '2. Não invente fatos nos temas e abordagens (números, estudos, depoimentos, datas, preços, descontos, vagas).',
  '3. Divulgação de curso só ANTES da data de início dele (quando a data existir).',
  '4. Equilibre: mais conteúdo educativo do que promocional (cerca de 70% educativo e 30% divulgação).',
  '5. Tendências com evidência fraca ou "sinal de mercado" devem virar temas de discussão crítica, nunca afirmações de eficácia.',
  '6. Respeite as quantidades por canal e o período informado. Distribua as datas ao longo das semanas.',
  'Responda APENAS com um objeto JSON, sem texto antes ou depois.',
].join('\n');

export function plannerPrompt(input: PlanInput, m: PlanMaterial, today: string): string {
  const weeks = weeksBetween(input.start, input.end);
  return [
    `Hoje é ${today}. Período do calendário: de ${input.start} a ${input.end} (${weeks} semana(s)).`,
    `Canais e quantidade de posts por semana: ${input.channels.map((c) => `${CHANNELS[c.channel]} (código "${c.channel}"): ${c.perWeek}`).join('; ')}.`,
    input.objectives.trim() ? `Objetivos do período: ${input.objectives.trim()}` : 'Objetivos do período: não informados — priorize educação e divulgação equilibrada.',
    '',
    '## Material disponível',
    '### Cursos e eBooks (C)',
    ...(m.catalog.length ? m.catalog.map((c) => `${c.code}: ${c.kind === 'course' ? 'Curso' : 'eBook'} "${c.title}" — ${c.status === 'active' ? 'à venda' : 'em preparação'}${c.start_date ? `, início em ${c.start_date}` : ''}`) : ['(nenhum cadastrado)']),
    '### Tendências pesquisadas (T)',
    ...(m.trends.length ? m.trends.map((t) => `${t.code}: "${t.title}" — evidência ${t.evidence.replace('_', ' ')} (pesquisa: ${t.report})`) : ['(nenhuma pesquisa concluída)']),
    '### Artigos aprovados (A)',
    ...(m.articles.length ? m.articles.map((a) => `${a.code}: "${a.title}"`) : ['(nenhum artigo aprovado)']),
    '',
    '## Formato da resposta (JSON)',
    '{ "posts": [ { "data": "AAAA-MM-DD", "canal": "instagram", "tema": "tema do post", "objetivo": "educar | engajar | divulgar curso | divulgar eBook | levar ao site", "formato": "ex.: carrossel, reels, texto, vídeo", "abordagem": "gancho ou ângulo em uma frase", "base": "C1 | T2 | A1 | null" } ] }',
  ].join('\n');
}

const s = (v: unknown, max: number) => (typeof v === 'string' ? v.trim().slice(0, max) : '');

/** Valida o calendário sugerido. Itens inválidos são descartados com aviso; nada é inventado pelo sistema. */
export function parsePlan(raw: string, input: PlanInput, m: PlanMaterial): { posts: PlannedPost[]; warnings: string[] } {
  const data = extractJsonObject(raw) as { posts?: unknown } | null;
  if (!data || !Array.isArray(data.posts)) throw new Error('A IA não devolveu o calendário no formato esperado.');
  const allowed = new Set(input.channels.map((c) => c.channel));
  const limit = input.channels.reduce((n, c) => n + c.perWeek, 0) * weeksBetween(input.start, input.end);
  const byCode = new Map<string, { kind: 'C' | 'T' | 'A'; ref: PlanMaterial['catalog'][number] | PlanMaterial['trends'][number] | PlanMaterial['articles'][number] }>();
  m.catalog.forEach((c) => byCode.set(c.code, { kind: 'C', ref: c }));
  m.trends.forEach((t) => byCode.set(t.code, { kind: 'T', ref: t }));
  m.articles.forEach((a) => byCode.set(a.code, { kind: 'A', ref: a }));

  const warnings: string[] = [];
  let outOfRange = 0, badChannel = 0, badBase = 0, afterStart = 0, overLimit = 0;
  const posts: PlannedPost[] = [];
  for (const p of data.posts as Record<string, unknown>[]) {
    if (!p || typeof p !== 'object') continue;
    const date = s(p.data, 10);
    const channel = s(p.canal, 20).toLowerCase() as Channel;
    const topic = s(p.tema, 300);
    if (!topic) continue;
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || Number.isNaN(Date.parse(date)) || date < input.start || date > input.end) { outOfRange++; continue; }
    if (!allowed.has(channel)) { badChannel++; continue; }
    const post: PlannedPost = {
      planned_date: date, channel, topic, objective: s(p.objetivo, 200), format: s(p.formato, 100), angle: s(p.abordagem, 500),
      catalog_item_id: null, trend_request_id: null, trend_index: null, article_id: null,
    };
    const baseCode = s(p.base, 10).toUpperCase();
    if (baseCode && baseCode !== 'NULL') {
      const base = byCode.get(baseCode);
      if (!base) badBase++;
      else if (base.kind === 'C') {
        const c = base.ref as PlanMaterial['catalog'][number];
        if (c.start_date && date >= c.start_date && /divulg|inscri|vend/i.test(`${post.objective} ${post.topic}`)) { afterStart++; continue; }
        post.catalog_item_id = c.id;
      } else if (base.kind === 'T') {
        const t = base.ref as PlanMaterial['trends'][number];
        post.trend_request_id = t.requestId;
        post.trend_index = t.index;
      } else post.article_id = (base.ref as PlanMaterial['articles'][number]).id;
    }
    if (posts.length >= limit) { overLimit++; continue; }
    posts.push(post);
  }
  if (outOfRange) warnings.push(`${outOfRange} sugestão(ões) com data fora do período foram descartadas.`);
  if (badChannel) warnings.push(`${badChannel} sugestão(ões) em canais não escolhidos foram descartadas.`);
  if (badBase) warnings.push(`${badBase} referência(s) a material inexistente foram ignoradas (o post ficou sem material de base).`);
  if (afterStart) warnings.push(`${afterStart} divulgação(ões) de curso marcadas para depois do início do curso foram descartadas.`);
  if (overLimit) warnings.push(`${overLimit} sugestão(ões) acima da quantidade pedida foram descartadas.`);
  if (posts.length === 0) throw new Error('Nenhuma sugestão válida no calendário devolvido pela IA.');
  posts.sort((a, b) => a.planned_date.localeCompare(b.planned_date) || a.channel.localeCompare(b.channel));
  return { posts, warnings };
}

// ------------------------------------------------------------------ texto do post

export const WRITER_SYSTEM = [
  'Você escreve posts e mensagens de divulgação para o InstitutoVet, instituição brasileira de educação em medicina veterinária. Escreva em português do Brasil.',
  'REGRAS INEGOCIÁVEIS:',
  '1. Os fatos (números, estudos, datas, preços, condições, nomes) só podem vir do MATERIAL DE BASE fornecido. Não acrescente fatos de memória.',
  '2. Afirmação técnica que precise de fonte e não esteja no material: escreva [FONTE NECESSÁRIA] logo depois. Dose, via ou intervalo de medicamento: [CONFERIR DOSE].',
  '3. Informação de divulgação que falte (link, preço, data): [INFORMAÇÃO NECESSÁRIA: o que falta].',
  '4. Nunca invente depoimentos, número de alunos, avaliações, garantias, descontos, vagas limitadas ou urgência. Não prometa resultados.',
  '5. Resultados preliminares ou "sinal de mercado" devem ser apresentados como tal, sem exagero. Ao comentar um estudo, diga o tipo (ex.: estudo retrospectivo) e cite a fonte do material.',
  '6. Ética da publicidade veterinária: sem sensacionalismo, sem conduta clínica como conselho ao público leigo.',
  `7. Depois do texto, numa linha sozinha, escreva exatamente: ${VERIFY_MARKER}`,
  '   e abaixo dela uma lista curta do que precisa ser conferido antes de publicar.',
].join('\n');

export interface PostForWriter {
  channel: Channel;
  topic: string;
  objective: string;
  format: string;
  angle: string;
}

export interface WriterMaterial {
  catalog?: CatalogItem | null;
  trend?: Trend | null;
  article?: { title: string; body: string } | null;
}

export function writerPrompt(post: PostForWriter, m: WriterMaterial, extra?: string): string {
  const blocks: string[] = [];
  if (m.catalog) blocks.push('### Curso/eBook', itemSheet(m.catalog));
  if (m.trend) {
    blocks.push(
      '### Tendência pesquisada',
      `Título: ${m.trend.titulo}`,
      `Descrição: ${m.trend.descricao}`,
      `Por que está em alta: ${m.trend.por_que_agora || 'não informado'}`,
      `Nível de evidência: ${m.trend.evidencia.replace('_', ' ')}`,
      'Fontes:',
      ...m.trend.fontes.map((f) => `- ${f.title} — ${f.url}`),
    );
  }
  if (m.article) {
    const body = m.article.body.length > 8000 ? `${m.article.body.slice(0, 8000)}\n[...trecho final omitido]` : m.article.body;
    blocks.push('### Artigo aprovado do InstitutoVet', `Título: ${m.article.title}`, body);
  }
  return [
    '## Post',
    `Canal: ${CHANNELS[post.channel]}`,
    `Tema: ${post.topic}`,
    `Objetivo: ${post.objective || 'não informado'}`,
    `Formato: ${post.format || 'não informado'}`,
    `Abordagem sugerida: ${post.angle || 'livre'}`,
    '',
    '## Material de base (única fonte de fatos)',
    ...(blocks.length ? blocks : ['(nenhum material ligado a este post — escreva um texto educativo geral; toda afirmação técnica precisa de [FONTE NECESSÁRIA])']),
    '',
    '## Como escrever',
    CHANNEL_GUIDE[post.channel],
    extra?.trim() ? `\n## Orientação adicional\n${extra.trim()}\n(Siga desde que não contrarie as regras.)` : '',
  ].join('\n');
}
