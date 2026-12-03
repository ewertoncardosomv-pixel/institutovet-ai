/**
 * Pesquisa de tendências veterinárias: instruções das IAs e validação do relatório.
 *
 * Garantia central: todo link do relatório vem dos metadados oficiais de busca das APIs
 * (OpenAI web_search, Google Search grounding, Claude web_search). A IA que consolida só pode
 * apontar para fontes por código (S1, S2…); códigos que não existem são descartados e tendências
 * sem nenhuma fonte válida são retiradas do relatório.
 */
import type { WebSource } from '../ai/types.js';
import { hostOf, normalizeUrl } from '../ai/types.js';
import { extractJsonObject } from '../lib/json.js';

export const AUDIENCES = {
  veterinarios: 'médicos-veterinários e estudantes de veterinária (público técnico)',
  tutores: 'tutores de animais de estimação (público leigo)',
  ambos: 'médicos-veterinários e tutores de animais',
} as const;
export type Audience = keyof typeof AUDIENCES;

export const PERIODS = { 30: 'últimos 30 dias', 90: 'últimos 3 meses', 365: 'últimos 12 meses' } as const;
export type PeriodDays = 30 | 90 | 365;

export interface TrendInputs {
  area: string;
  foco?: string;
  publico: Audience;
  periodo: PeriodDays;
}

export const EVIDENCE = ['forte', 'moderada', 'fraca', 'sinal_de_mercado'] as const;
export type Evidence = (typeof EVIDENCE)[number];

export interface IndexedSource extends WebSource { id: string; providers: string[] }

export interface Trend {
  titulo: string;
  descricao: string;
  por_que_agora: string;
  evidencia: Evidence;
  relevancia_brasil: string;
  fontes: { id: string; url: string; title: string }[];
  /** Calculado pelo sistema: IAs cujas pesquisas trouxeram as fontes desta tendência. */
  encontrada_por: string[];
  ideias: { artigo: string; curso: string; post: string };
}

export interface TrendReport {
  resumo: string;
  tendencias: Trend[];
  lacunas: string[];
  avisos: string[];
  fontes: IndexedSource[];
}

function today(): string {
  return new Intl.DateTimeFormat('pt-BR', { timeZone: 'America/Sao_Paulo', day: '2-digit', month: 'long', year: 'numeric' }).format(new Date());
}

export function researcherSystem(): string {
  return [
    'Você é pesquisador(a) de tendências em medicina veterinária para o InstitutoVet, instituição brasileira de educação veterinária (cursos, livros e conteúdo).',
    'Escreva em português do Brasil. Use a ferramenta de busca na internet: a resposta precisa se apoiar no que você encontrar nas buscas.',
    'REGRAS INEGOCIÁVEIS:',
    '1. Só afirme o que as páginas encontradas sustentam. Não invente estudos, autores, números, percentuais, datas ou eventos.',
    '2. Se não encontrar evidência recente para algo, diga isso claramente em vez de supor.',
    '3. Diferencie evidência científica (artigo revisado por pares, diretriz de associação, órgão oficial) de notícia, opinião ou movimento de mercado.',
    '4. Prefira fontes primárias e confiáveis: periódicos científicos (PubMed, JAVMA, JVIM, Veterinary Record, Frontiers in Veterinary Science, JFMS), diretrizes (WSAVA, AAHA, ISFM, IRIS, ACVIM), órgãos e entidades (CFMV, MAPA, ANCLIVEPA) e congressos.',
    '5. Não indique doses nem condutas terapêuticas específicas.',
  ].join('\n');
}

export function researcherPrompt(i: TrendInputs): string {
  return [
    `Data de hoje: ${today()}.`,
    `Área pesquisada: ${i.area}`,
    i.foco ? `Foco desejado: ${i.foco}` : '',
    `Público dos conteúdos que o InstitutoVet vai produzir: ${AUDIENCES[i.publico]}.`,
    `Período: ${PERIODS[i.periodo]} (priorize o que foi publicado ou ganhou destaque nesse período).`,
    '',
    'Tarefa: encontre de 4 a 8 tendências reais e recentes nessa área — novos estudos, diretrizes atualizadas, técnicas, doenças ou temas em alta, mudanças de regulamentação e interesse crescente do público.',
    'Para cada tendência escreva:',
    '- **Nome da tendência**',
    '- O que é (2 a 4 frases).',
    '- Por que está em alta agora, citando o que foi encontrado (publicação, diretriz, evento, notícia) e a data.',
    '- Tipo de evidência: científica forte / científica moderada / preliminar / sinal de mercado.',
    '- Relevância para o Brasil, se as fontes permitirem dizer (senão: "não avaliado").',
    'Ao final, liste o que você procurou e não encontrou evidência.',
  ].filter((l) => l !== '').join('\n');
}

/**
 * Numera as fontes de todas as IAs (S1, S2…), juntando a mesma página encontrada por mais de uma IA,
 * e troca as marcações locais [n] de cada texto pelos códigos globais [Sk].
 */
export function indexSources(results: { provider: string; text: string; sources: WebSource[] }[]): {
  sources: IndexedSource[];
  texts: { provider: string; text: string }[];
} {
  const sources: IndexedSource[] = [];
  const byUrl = new Map<string, IndexedSource>();
  const texts = results.map((r) => {
    const local = r.sources.map((s) => {
      const key = normalizeUrl(s.url);
      let entry = byUrl.get(key);
      if (!entry) {
        entry = { id: `S${sources.length + 1}`, url: s.url, title: s.title || hostOf(s.url), providers: [] };
        sources.push(entry);
        byUrl.set(key, entry);
      }
      if (!entry.providers.includes(r.provider)) entry.providers.push(r.provider);
      return entry.id;
    });
    const text = r.text.replace(/\[(\d+)\]/g, (m, n: string) => {
      const id = local[Number(n) - 1];
      return id ? `[${id}]` : m;
    });
    return { provider: r.provider, text };
  });
  return { sources, texts };
}

export function consolidatorSystem(): string {
  return [
    'Você consolida pesquisas de tendências veterinárias feitas por várias IAs para o InstitutoVet. Escreva em português do Brasil.',
    'REGRAS INEGOCIÁVEIS:',
    '1. Use SOMENTE o que está nas pesquisas recebidas. Não acrescente fatos, números, estudos ou datas que não estejam nelas.',
    '2. Toda tendência precisa apontar as fontes que a sustentam pelos códigos da lista (ex.: "S3"). Não escreva links nem invente códigos.',
    '3. Se uma tendência aparece sem nenhuma fonte na pesquisa, não a inclua; mencione-a em "lacunas".',
    '4. Junte tendências repetidas encontradas por IAs diferentes numa só.',
    '5. Classifique a evidência com honestidade: "forte" só para diretrizes, revisões sistemáticas ou vários estudos concordantes; "moderada" para estudos isolados revisados por pares; "fraca" para relatos, estudos preliminares ou opinião; "sinal_de_mercado" para notícias, lançamentos e comportamento do público.',
    '6. Ideias de conteúdo devem ser coerentes com a evidência: não proponha afirmar como certo o que é preliminar.',
    '7. Use os códigos S somente no campo "fontes". Nos textos, refira-se à fonte pelo tipo (ex.: "um estudo retrospectivo publicado em setembro"), nunca pelo código.',
    'Responda APENAS com um objeto JSON, sem texto antes ou depois.',
  ].join('\n');
}

export function consolidatorPrompt(i: TrendInputs, texts: { label: string; text: string }[], sources: IndexedSource[]): string {
  return [
    `Área: ${i.area}${i.foco ? ` — foco: ${i.foco}` : ''}`,
    `Público: ${AUDIENCES[i.publico]}. Período: ${PERIODS[i.periodo]}.`,
    '',
    '## Lista de fontes verificadas (as únicas que podem ser usadas)',
    ...sources.map((s) => `${s.id}: ${s.title} (${hostOf(s.url)})`),
    '',
    ...texts.flatMap((t) => [`## Pesquisa feita por ${t.label}`, t.text, '']),
    '## Formato da resposta (JSON)',
    '{',
    '  "resumo": "2 a 4 frases com o panorama geral",',
    '  "tendencias": [',
    '    {',
    '      "titulo": "nome curto da tendência",',
    '      "descricao": "o que é, em 2 a 4 frases",',
    '      "por_que_agora": "o que foi encontrado que mostra que está em alta",',
    '      "evidencia": "forte | moderada | fraca | sinal_de_mercado",',
    '      "relevancia_brasil": "o que as fontes permitem dizer sobre o Brasil, ou \\"não avaliado\\"",',
    '      "fontes": ["S1", "S4"],',
    '      "ideias": { "artigo": "título de artigo", "curso": "ideia de curso ou aula", "post": "ideia de post para redes sociais" }',
    '    }',
    '  ],',
    '  "lacunas": ["o que não teve evidência suficiente"]',
    '}',
    'Ordene as tendências da mais para a menos relevante para o público indicado. No máximo 10 tendências.',
  ].join('\n');
}

/** A IA respondeu, mas o relatório não pôde ser aproveitado (formato errado ou sem fontes). */
export class ReportFormatError extends Error {
  constructor(message: string) { super(message); this.name = 'ReportFormatError'; }
}

const str = (v: unknown, max = 2000): string => (typeof v === 'string' ? v.trim().slice(0, max) : '');

/** Troca códigos S que escaparam para o texto pelo site da fonte (ex.: "S3" → "pmc.ncbi.nlm.nih.gov"). */
function humanizeCodes(text: string, byId: Map<string, IndexedSource>): string {
  return text.replace(/\b(S\d{1,3})\b/g, (m) => {
    const s = byId.get(m.toUpperCase());
    return s ? `a fonte de ${hostOf(s.url)}` : m;
  });
}

/**
 * Valida a resposta da IA consolidadora. Lança erro se não houver JSON utilizável.
 * Fontes inexistentes são descartadas; tendências sem fonte válida saem do relatório (com aviso).
 */
export function parseReport(raw: string, sources: IndexedSource[], warnings: string[]): TrendReport {
  const data = extractJsonObject(raw) as Record<string, unknown> | null;
  if (!data || typeof data !== 'object' || !Array.isArray(data.tendencias)) {
    throw new ReportFormatError('a consolidação não devolveu o relatório no formato esperado.');
  }
  const byId = new Map(sources.map((s) => [s.id.toUpperCase(), s]));
  const avisos = [...warnings];
  const tendencias: Trend[] = [];
  let invalidRefs = 0;
  for (const t of data.tendencias.slice(0, 10) as Record<string, unknown>[]) {
    if (!t || typeof t !== 'object') continue;
    const titulo = str(t.titulo, 200);
    if (!titulo) continue;
    const ids = Array.isArray(t.fontes) ? t.fontes.map((x) => str(x, 10).toUpperCase()) : [];
    const fontes = [...new Set(ids)].map((id) => byId.get(id)).filter((s): s is IndexedSource => {
      if (!s) invalidRefs++;
      return !!s;
    });
    if (fontes.length === 0) {
      avisos.push(`A tendência "${titulo}" foi retirada do relatório porque não apontou nenhuma fonte verificada.`);
      continue;
    }
    const ev = str(t.evidencia, 30).toLowerCase().replace(/\s+/g, '_');
    const ideias = (t.ideias && typeof t.ideias === 'object' ? t.ideias : {}) as Record<string, unknown>;
    tendencias.push({
      titulo,
      descricao: humanizeCodes(str(t.descricao), byId),
      por_que_agora: humanizeCodes(str(t.por_que_agora), byId),
      evidencia: (EVIDENCE as readonly string[]).includes(ev) ? (ev as Evidence) : 'fraca',
      relevancia_brasil: humanizeCodes(str(t.relevancia_brasil, 1000), byId) || 'não avaliado',
      fontes: fontes.map((s) => ({ id: s.id, url: s.url, title: s.title })),
      encontrada_por: [...new Set(fontes.flatMap((s) => s.providers))],
      ideias: { artigo: str(ideias.artigo, 300), curso: str(ideias.curso, 300), post: str(ideias.post, 300) },
    });
  }
  if (invalidRefs) avisos.push(`${invalidRefs} referência(s) a fontes inexistentes foram ignoradas na consolidação.`);
  if (tendencias.length === 0) throw new ReportFormatError('nenhuma tendência apontou fonte verificada.');
  const lacunas = Array.isArray(data.lacunas) ? data.lacunas.map((x) => humanizeCodes(str(x, 500), byId)).filter(Boolean).slice(0, 15) : [];
  return { resumo: humanizeCodes(str(data.resumo, 2000), byId), tendencias, lacunas, avisos, fontes: sources };
}

const EVIDENCE_LABEL: Record<Evidence, string> = {
  forte: 'Evidência forte', moderada: 'Evidência moderada', fraca: 'Evidência fraca/preliminar', sinal_de_mercado: 'Sinal de mercado',
};

/** Versão em Markdown do relatório (histórico e exportação). */
export function reportToMarkdown(title: string, r: TrendReport, labels: Record<string, string>): string {
  const out = [`# ${title}`, '', r.resumo, ''];
  r.tendencias.forEach((t, i) => {
    out.push(`## ${i + 1}. ${t.titulo}`, '', `**${EVIDENCE_LABEL[t.evidencia]}** · encontrada por: ${t.encontrada_por.map((p) => labels[p] ?? p).join(', ')}`, '');
    if (t.descricao) out.push(t.descricao, '');
    if (t.por_que_agora) out.push(`**Por que agora:** ${t.por_que_agora}`, '');
    out.push(`**Brasil:** ${t.relevancia_brasil}`, '');
    out.push('**Ideias de conteúdo**', `- Artigo: ${t.ideias.artigo || '—'}`, `- Curso: ${t.ideias.curso || '—'}`, `- Post: ${t.ideias.post || '—'}`, '');
    out.push('**Fontes**', ...t.fontes.map((f) => `- [${f.title}](${f.url})`), '');
  });
  if (r.lacunas.length) out.push('## Sem evidência suficiente', ...r.lacunas.map((l) => `- ${l}`), '');
  if (r.avisos.length) out.push('## Avisos do sistema', ...r.avisos.map((l) => `- ${l}`), '');
  return out.join('\n');
}
