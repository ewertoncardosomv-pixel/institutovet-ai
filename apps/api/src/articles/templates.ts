/**
 * Roteiros do módulo de Artigos. Cada roteiro define:
 *  - os campos do formulário que o administrador preenche;
 *  - as etapas da linha de produção (pesquisa → redação → revisão → versão final) e as instruções de cada uma.
 *
 * Regras que valem para TODOS os roteiros (em BASE_RULES):
 *  - nenhuma referência, autor, DOI, estatística ou estudo pode ser inventado;
 *  - só se cita o que o administrador listou em "Referências";
 *  - afirmação que precisa de fonte e não tem → [FONTE NECESSÁRIA]; toda dose → [CONFERIR DOSE].
 */
import type { PipelineStep } from '../ai/pipeline.js';

export const VERIFY_MARKER = '---PONTOS-A-VERIFICAR---';

export interface TemplateField {
  key: string;
  label: string;
  kind: 'text' | 'textarea' | 'select';
  required?: boolean;
  help?: string;
  placeholder?: string;
  options?: { value: string; label: string }[];
  maxLength?: number;
}

export interface ArticleTemplate {
  id: string;
  name: string;
  description: string;
  contentType: 'article' | 'other';
  fields: TemplateField[];
  /** Campo usado como título do rascunho. */
  titleField: string;
  steps: PipelineStep[];
  /** IA sugerida para cada etapa (o administrador pode trocar). */
  defaults: Record<string, string>;
}

const BASE_RULES = [
  'Você trabalha para o InstitutoVet, instituição de educação em medicina veterinária no Brasil. Escreva em português do Brasil.',
  'REGRAS INEGOCIÁVEIS:',
  '1. Nunca invente referências, autores, anos, títulos de artigos, DOIs, links, estatísticas, percentuais ou estudos.',
  '2. Só cite as referências que estiverem na lista "Referências fornecidas". Se a lista estiver vazia, não cite nenhuma referência específica.',
  '3. Quando uma afirmação precisar de fonte e não houver referência fornecida que a sustente, escreva [FONTE NECESSÁRIA] logo após a afirmação.',
  '4. Toda dose, posologia, via ou intervalo de medicamento deve vir seguida de [CONFERIR DOSE].',
  '5. Se não tiver certeza de um fato clínico, diga isso no texto ou marque [FONTE NECESSÁRIA] — não preencha lacunas com suposições.',
  '6. Não inclua nomes de tutores, de animais ou dados que identifiquem pessoas.',
].join('\n');

const LENGTH = [
  { value: 'curto', label: 'Curto (cerca de 800 palavras)' },
  { value: 'medio', label: 'Médio (cerca de 1.500 palavras)' },
  { value: 'longo', label: 'Longo (cerca de 2.500 palavras)' },
];
const WORDS: Record<string, string> = { curto: 'cerca de 800 palavras', medio: 'cerca de 1.500 palavras', longo: 'cerca de 2.500 palavras' };

const refsField: TemplateField = {
  key: 'referencias', label: 'Referências fornecidas', kind: 'textarea', maxLength: 20_000,
  help: 'Cole as referências que você já tem (uma por linha). As IAs só podem citar o que estiver aqui.',
  placeholder: 'Ex.: Autor A, Autor B. Título do artigo. Revista, ano;vol(n):páginas.',
};

function block(title: string, value: string | undefined): string {
  return `### ${title}\n${value?.trim() ? value.trim() : '(não informado)'}`;
}

function refsBlock(inputs: Record<string, string>): string {
  return block('Referências fornecidas', inputs.referencias?.trim() ? inputs.referencias : '(nenhuma — não cite referências específicas)');
}

/** Etapas padrão: pesquisa/esboço → redação → revisão crítica → versão final. */
function standardSteps(o: {
  briefing: (i: Record<string, string>) => string;
  writerRole: string;
  audience: string;
  structure: string;
  length?: (i: Record<string, string>) => string;
}): PipelineStep[] {
  return [
    {
      key: 'pesquisa', label: 'Pesquisa e esboço', role: 'contribution', maxOutputTokens: 4000,
      system: `${BASE_RULES}\n\nSeu papel: PESQUISADOR(A). Você prepara a base para a redação. Não escreva o texto final.`,
      prompt: ({ inputs }) => [
        '## PEDIDO',
        o.briefing(inputs),
        refsBlock(inputs),
        '## O QUE ENTREGAR',
        `1. Esboço com a estrutura proposta (${o.structure}), com os tópicos de cada seção.`,
        '2. Pontos-chave técnicos de cada seção, indicando qual referência fornecida sustenta cada um (ou [FONTE NECESSÁRIA]).',
        '3. Lista de lacunas: o que precisaria de fonte ou dado que não foi fornecido.',
        '4. Erros comuns ou mitos sobre o tema que o texto deve evitar ou esclarecer.',
      ].join('\n\n'),
    },
    {
      key: 'redacao', label: 'Redação', role: 'contribution', maxOutputTokens: 8000,
      system: `${BASE_RULES}\n\nSeu papel: ${o.writerRole}. Público: ${o.audience}.`,
      prompt: ({ inputs, outputs }) => [
        '## PEDIDO',
        o.briefing(inputs),
        refsBlock(inputs),
        '## ESBOÇO E PONTOS-CHAVE (feitos pela etapa de pesquisa)',
        outputs.pesquisa ?? '',
        '## O QUE ENTREGAR',
        `Escreva o texto completo em Markdown, começando com "# " + título, com subtítulos "## ". Estrutura: ${o.structure}.`,
        o.length ? `Tamanho: ${o.length(inputs)}.` : '',
        [
          'Elementos visuais (obrigatórios quando o conteúdo pedir):',
          '- Tabela em Markdown sempre que houver comparação, doses, critérios diagnósticos, classificações ou dados organizados. Use cabeçalho e uma linha por item.',
          '- Fluxograma de decisão escrito como tabela "Se… → então…" ou lista numerada com ramos "Sim" e "Não". Nunca como texto corrido.',
          '- Figuras como marcadores no ponto do texto em que entram, no formato [FIGURA N: legenda — o que deve mostrar]. Não descreva a imagem no corpo do texto.',
          'Não invente dados para preencher uma tabela: se o dado não foi fornecido, use [INFORMAÇÃO NECESSÁRIA: …].',
        ].join('\n'),
        'Mantenha as marcações [FONTE NECESSÁRIA] e [CONFERIR DOSE] onde se aplicarem. Se usar referências fornecidas, liste-as ao final em "## Referências".',
      ].filter(Boolean).join('\n\n'),
    },
    {
      key: 'revisao', label: 'Revisão crítica', role: 'review', maxOutputTokens: 4000,
      system: `${BASE_RULES}\n\nSeu papel: REVISOR(A) CIENTÍFICO(A) exigente. Você não reescreve o texto: aponta problemas com precisão.`,
      prompt: ({ inputs, outputs }) => [
        '## PEDIDO ORIGINAL',
        o.briefing(inputs),
        refsBlock(inputs),
        '## TEXTO PARA REVISAR',
        outputs.redacao ?? '',
        '## O QUE ENTREGAR',
        [
          'Uma lista numerada de problemas. Para cada um: o trecho exato (entre aspas), o problema e a correção sugerida. Verifique especialmente:',
          '- afirmações clínicas imprecisas, desatualizadas ou exageradas;',
          '- doses, vias e intervalos (todos precisam de [CONFERIR DOSE]);',
          '- qualquer referência citada que NÃO esteja na lista de referências fornecidas (deve ser removida);',
          '- afirmações que precisam de [FONTE NECESSÁRIA] e não estão marcadas;',
          '- falta de tabela, fluxograma ou marcador de figura onde o conteúdo pedia (indique o trecho onde deveria entrar);',
          `- adequação ao público (${o.audience}), clareza e coerência com a estrutura pedida.`,
          'Termine com uma nota de 0 a 10 para o texto e o motivo.',
        ].join('\n'),
      ].join('\n\n'),
    },
    {
      key: 'final', label: 'Versão final', role: 'final', maxOutputTokens: 9000,
      system: `${BASE_RULES}\n\nSeu papel: ${o.writerRole}, entregando a versão final depois da revisão.`,
      prompt: ({ inputs, outputs }) => [
        '## PEDIDO ORIGINAL',
        o.briefing(inputs),
        refsBlock(inputs),
        '## TEXTO ATUAL',
        outputs.redacao ?? '',
        '## REVISÃO CRÍTICA RECEBIDA',
        outputs.revisao ?? '',
        '## O QUE ENTREGAR',
        [
          'Reescreva o texto aplicando as correções pertinentes da revisão. Entregue em Markdown, começando com "# " + título.',
          'Mantenha [FONTE NECESSÁRIA] e [CONFERIR DOSE] onde continuarem valendo. Remova qualquer referência que não esteja na lista fornecida.',
          `Depois do texto, numa linha sozinha, escreva exatamente: ${VERIFY_MARKER}`,
          'E abaixo dela, em lista, tudo o que um veterinário precisa conferir antes de aprovar: cada [FONTE NECESSÁRIA], cada [CONFERIR DOSE] e pontos da revisão que você não pôde resolver.',
          'Não escreva nada depois dessa lista.',
        ].join('\n'),
      ].join('\n\n'),
    },
  ];
}

export const TEMPLATES: ArticleTemplate[] = [
  {
    id: 'revisao',
    name: 'Artigo de revisão',
    description: 'Texto técnico para médicos-veterinários e estudantes sobre um tema clínico, organizado como revisão de literatura.',
    contentType: 'article',
    titleField: 'tema',
    fields: [
      { key: 'tema', label: 'Tema', kind: 'text', required: true, maxLength: 200, placeholder: 'Ex.: Doença do disco intervertebral toracolombar em cães' },
      { key: 'foco', label: 'Foco e objetivo', kind: 'textarea', maxLength: 3000, placeholder: 'Ex.: abordagem diagnóstica e decisão entre tratamento clínico e cirúrgico' },
      { key: 'obrigatorios', label: 'Pontos que não podem faltar', kind: 'textarea', maxLength: 3000 },
      refsField,
      { key: 'tamanho', label: 'Tamanho', kind: 'select', options: LENGTH },
    ],
    steps: standardSteps({
      writerRole: 'REDATOR(A) CIENTÍFICO(A) veterinário(a)',
      audience: 'médicos-veterinários e estudantes de medicina veterinária',
      structure: 'introdução, etiologia/fisiopatologia, sinais clínicos, diagnóstico, tratamento, prognóstico, considerações finais',
      briefing: (i) => [block('Tema', i.tema), block('Foco e objetivo', i.foco), block('Pontos que não podem faltar', i.obrigatorios)].join('\n\n'),
      length: (i) => WORDS[i.tamanho ?? 'medio'] ?? WORDS.medio!,
    }),
    defaults: { pesquisa: 'gemini', redacao: 'anthropic', revisao: 'openai', final: 'anthropic' },
  },
  {
    id: 'caso',
    name: 'Relato de caso clínico',
    description: 'Transforma os dados de um caso atendido em relato estruturado, com discussão apoiada nas suas referências.',
    contentType: 'article',
    titleField: 'titulo',
    fields: [
      { key: 'titulo', label: 'Título provisório', kind: 'text', required: true, maxLength: 200 },
      { key: 'paciente', label: 'Paciente (espécie, raça, idade, sexo)', kind: 'text', required: true, maxLength: 300, help: 'Não informe nome do animal nem do tutor.' },
      { key: 'historico', label: 'Histórico e exame clínico', kind: 'textarea', required: true, maxLength: 10_000 },
      { key: 'exames', label: 'Exames complementares e resultados', kind: 'textarea', maxLength: 10_000 },
      { key: 'tratamento', label: 'Tratamento e evolução', kind: 'textarea', required: true, maxLength: 10_000 },
      { key: 'discussao', label: 'O que destacar na discussão', kind: 'textarea', maxLength: 3000 },
      refsField,
    ],
    steps: standardSteps({
      writerRole: 'REDATOR(A) CIENTÍFICO(A) veterinário(a), especialista em relatos de caso',
      audience: 'médicos-veterinários',
      structure: 'introdução, relato do caso, discussão, conclusão',
      briefing: (i) => [
        'Use SOMENTE os dados do caso abaixo. Não acrescente exames, resultados, datas ou condutas que não foram informados.',
        block('Título provisório', i.titulo), block('Paciente', i.paciente), block('Histórico e exame clínico', i.historico),
        block('Exames complementares', i.exames), block('Tratamento e evolução', i.tratamento), block('O que destacar na discussão', i.discussao),
      ].join('\n\n'),
    }),
    defaults: { pesquisa: 'gemini', redacao: 'anthropic', revisao: 'openai', final: 'anthropic' },
  },
  {
    id: 'tutores',
    name: 'Artigo para tutores (blog)',
    description: 'Texto acessível para tutores de cães e gatos, com orientação responsável e chamada para ação.',
    contentType: 'article',
    titleField: 'tema',
    fields: [
      { key: 'tema', label: 'Tema', kind: 'text', required: true, maxLength: 200, placeholder: 'Ex.: Meu cachorro está arrastando as patas: o que pode ser?' },
      { key: 'publico', label: 'Público', kind: 'select', options: [
        { value: 'caes', label: 'Tutores de cães' }, { value: 'gatos', label: 'Tutores de gatos' }, { value: 'ambos', label: 'Tutores de cães e gatos' },
      ] },
      { key: 'mensagem', label: 'Mensagem principal', kind: 'textarea', maxLength: 2000, placeholder: 'Ex.: sinais neurológicos são urgência; procure atendimento rápido' },
      { key: 'cta', label: 'Chamada para ação no final', kind: 'text', maxLength: 300, placeholder: 'Ex.: conhecer os cursos do InstitutoVet' },
      refsField,
      { key: 'tamanho', label: 'Tamanho', kind: 'select', options: LENGTH.slice(0, 2) },
    ],
    steps: standardSteps({
      writerRole: 'REDATOR(A) de divulgação veterinária para tutores',
      audience: 'tutores leigos — linguagem simples, sem jargão (explique termos técnicos), tom acolhedor e responsável',
      structure: 'abertura que conversa com a dúvida do tutor, explicação simples, sinais de alerta, quando procurar o veterinário, o que NÃO fazer em casa, fechamento com a chamada para ação',
      briefing: (i) => [
        block('Tema', i.tema), block('Público', ({ caes: 'tutores de cães', gatos: 'tutores de gatos', ambos: 'tutores de cães e gatos' } as Record<string, string>)[i.publico ?? 'ambos']),
        block('Mensagem principal', i.mensagem), block('Chamada para ação', i.cta),
        'Importante: o texto orienta, mas nunca substitui a consulta. Não indique medicamentos nem doses para o tutor dar por conta própria.',
      ].join('\n\n'),
      length: (i) => WORDS[i.tamanho ?? 'curto'] ?? WORDS.curto!,
    }),
    defaults: { pesquisa: 'gemini', redacao: 'anthropic', revisao: 'openai', final: 'anthropic' },
  },
  {
    id: 'resumo',
    name: 'Resumo comentado de estudo',
    description: 'Resume e comenta criticamente um estudo científico a partir do texto que você colar (resumo ou artigo).',
    contentType: 'article',
    titleField: 'estudo',
    fields: [
      { key: 'estudo', label: 'Referência do estudo', kind: 'text', required: true, maxLength: 500, help: 'Autores, título, revista e ano, como aparecem no artigo.' },
      { key: 'texto', label: 'Texto do estudo (resumo ou artigo)', kind: 'textarea', required: true, maxLength: 60_000, help: 'Cole o resumo (abstract) ou o texto. A análise se limita ao que for colado aqui.' },
      { key: 'publico', label: 'Público', kind: 'select', options: [
        { value: 'vets', label: 'Médicos-veterinários' }, { value: 'tutores', label: 'Tutores' },
      ] },
      { key: 'foco', label: 'Foco do comentário', kind: 'textarea', maxLength: 2000, placeholder: 'Ex.: o que muda na prática clínica' },
    ],
    steps: standardSteps({
      writerRole: 'REDATOR(A) CIENTÍFICO(A) veterinário(a), com leitura crítica de estudos',
      audience: 'definido no pedido',
      structure: 'o que o estudo investigou, como foi feito, principais resultados, limitações, o que significa na prática',
      briefing: (i) => [
        'Analise SOMENTE o estudo abaixo. Não atribua a ele resultados, números ou conclusões que não estejam no texto colado.',
        `A referência citável é apenas: ${i.estudo ?? '(não informada)'}`,
        block('Texto do estudo', i.texto),
        block('Público', i.publico === 'tutores' ? 'tutores leigos (linguagem simples)' : 'médicos-veterinários'),
        block('Foco do comentário', i.foco),
      ].join('\n\n'),
    }),
    defaults: { pesquisa: 'gemini', redacao: 'anthropic', revisao: 'openai', final: 'anthropic' },
  },
];

export function getTemplate(id: string): ArticleTemplate | undefined {
  return TEMPLATES.find((t) => t.id === id);
}

/** Separa a saída final em texto do artigo e lista de pontos a verificar. */
export function splitFinalOutput(text: string): { body: string; verification: string } {
  const idx = text.indexOf(VERIFY_MARKER);
  if (idx === -1) {
    // A IA não usou o marcador: guarda tudo no corpo e avisa que a lista não foi separada.
    return { body: text.trim(), verification: '' };
  }
  return { body: text.slice(0, idx).trim(), verification: text.slice(idx + VERIFY_MARKER.length).trim() };
}

/** Itens marcados no texto que exigem conferência humana (contagem objetiva). */
export function countMarkers(text: string): { fonte: number; dose: number } {
  return {
    fonte: (text.match(/\[FONTE NECESSÁRIA\]/g) ?? []).length,
    dose: (text.match(/\[CONFERIR DOSE\]/g) ?? []).length,
  };
}
