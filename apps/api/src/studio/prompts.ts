/**
 * Instruções de cada etapa do Studio. Regra comum: nada de inventar referência, protocolo, dose ou número.
 * O que faltar vira marcação ([FONTE NECESSÁRIA], [CONFERIR DOSE], [INFORMAÇÃO NECESSÁRIA: ...]),
 * e marcação pendente bloqueia a aprovação.
 */
import { VISUAL_TYPES, WORDS_PER_MINUTE, type LessonPlan, type LessonScript } from './script.js';

export interface LessonBrief {
  topic: string; course_name: string; discipline: string; objectives: string; duration_min: number; modality: string;
  teacher_name: string | null; teacher_specialty: string | null; references_text: string; materials_text: string;
}

const MODALITY: Record<string, string> = {
  avatar: 'Professor avatar: o professor fala para a câmera na maior parte do tempo, com slides e imagens de apoio.',
  whiteboard: 'Quadro branco: uma mão escreve e desenha num quadro branco; texto curto na tela, fórmulas e cálculos passo a passo.',
  ilustrada: 'Aula ilustrada: narração com slides, fotos, ilustrações, esquemas e gráficos.',
  hibrida: 'Aula híbrida: alterna o professor (avatar) com slides, imagens e quadro branco.',
};

const RULES = [
  'Regras obrigatórias (ensino de medicina veterinária):',
  '- Não invente referências, estudos, protocolos terapêuticos, doses nem números. Use só o que está nas fontes recebidas.',
  '- Afirmação técnica sem fonte disponível: escreva [FONTE NECESSÁRIA] logo depois dela.',
  '- Toda dose, taxa de infusão ou protocolo: escreva [CONFERIR DOSE] logo depois, mesmo com fonte (o professor confere).',
  '- Dado específico que não está nas fontes (ex.: carga horária do curso): [INFORMAÇÃO NECESSÁRIA: o que falta].',
  '- Se as fontes divergirem, diga que há divergência e cite as duas.',
  '- Português do Brasil, linguagem de professor para médicos-veterinários e estudantes; termos técnicos corretos.',
].join('\n');

function brief(b: LessonBrief): string {
  return [
    `Tema da aula: ${b.topic}`,
    b.course_name ? `Curso: ${b.course_name}` : '',
    b.discipline ? `Disciplina: ${b.discipline}` : '',
    b.teacher_name ? `Professor: ${b.teacher_name}${b.teacher_specialty ? ` (${b.teacher_specialty})` : ''}` : '',
    `Objetivos de aprendizagem: ${b.objectives || '(não informados: proponha objetivos coerentes com o tema)'}`,
    `Duração da aula: ${b.duration_min} minutos (cerca de ${b.duration_min * WORDS_PER_MINUTE} palavras de narração)`,
    `Modalidade: ${MODALITY[b.modality] ?? b.modality}`,
  ].filter(Boolean).join('\n');
}

export function teacherSources(b: LessonBrief): string {
  const parts: string[] = [];
  const refs = b.references_text.split('\n').map((l) => l.trim()).filter(Boolean);
  if (refs.length) parts.push(`Referências bibliográficas do professor (cite como R1, R2…):\n${refs.map((r, i) => `R${i + 1}. ${r}`).join('\n')}`);
  if (b.materials_text.trim()) parts.push(`Material do professor (cite como M1):\n${b.materials_text.trim().slice(0, 30000)}`);
  return parts.join('\n\n');
}

export const teacherSourceCodes = (b: LessonBrief): string[] => [
  ...b.references_text.split('\n').map((l) => l.trim()).filter(Boolean).map((_, i) => `R${i + 1}`),
  ...(b.materials_text.trim() ? ['M1'] : []),
];

// ---- Etapa 2: pesquisa ----------------------------------------------------------------------
export const RESEARCH_SYSTEM = [
  'Você é pesquisador em medicina veterinária preparando o material científico de uma videoaula.',
  'Use a busca na internet. Priorize: diretrizes e consensos (ex.: WSAVA, ACVIM, ISFM, AAHA), revisões, livros-texto e periódicos revisados por pares; evite blogs e sites comerciais.',
  'Entregue um resumo organizado por tópicos com os pontos essenciais para a aula, indicando a fonte de cada afirmação.',
  'Inclua: conceitos, fisiopatologia, diagnóstico, conduta e erros comuns, conforme o tema. Doses e protocolos só como aparecem nas fontes, com a fonte.',
  'Aponte o que é controverso ou tem evidência fraca. Não invente nada.',
].join('\n');

export const researchPrompt = (b: LessonBrief) => [brief(b), teacherSources(b) ? `\nO professor também enviou material próprio (use como base e complemente):\n${teacherSources(b).slice(0, 8000)}` : ''].join('\n');

// ---- Etapa 3: plano ---------------------------------------------------------------------------
export const PLAN_SYSTEM = [
  'Você é pedagogo especialista em ensino de medicina veterinária. Monte o plano da videoaula.',
  RULES,
  'Responda SOMENTE com um objeto JSON neste formato:',
  '{"titulo": "...", "publico": "...", "objetivos": ["..."], "capitulos": [{"titulo": "...", "objetivo": "...", "minutos": 2.5, "pontos": ["..."]}]}',
  'A soma dos minutos dos capítulos deve ser igual à duração pedida. Capítulos curtos (1 a 4 minutos). Comece por uma abertura com o problema clínico e termine com uma síntese.',
].join('\n');

export const planPrompt = (b: LessonBrief, research: string) => [brief(b), `\nMaterial científico (com fontes S1, S2…):\n${research}`, teacherSources(b) ? `\n${teacherSources(b)}` : ''].join('\n');

// ---- Etapa 4: roteiro -------------------------------------------------------------------------
export const SCRIPT_SYSTEM = [
  'Você é roteirista de videoaulas de medicina veterinária. Escreva o roteiro completo, pronto para narrar.',
  RULES,
  'Responda SOMENTE com um objeto JSON neste formato:',
  '{"titulo": "...", "capitulos": [{"titulo": "...", "trechos": [{"fala": "texto narrado", "visual": {"tipo": "slide", "descricao": "o que aparece", "texto_tela": "texto curto na tela", "formula": ""}, "fontes": ["S1"]}]}], "exercicios": [{"pergunta": "...", "alternativas": ["a", "b", "c", "d"], "resposta": "...", "explicacao": "..."}]}',
  `"tipo" do visual: ${VISUAL_TYPES.join(', ')}. Use "quadro" para cálculos e esquemas desenhados à mão, "formula" para uma fórmula em destaque (escreva-a em LaTeX no campo "formula"), "avatar" para o professor falando à câmera.`,
  'Cada trecho = uma ideia, de 1 a 3 frases faladas (15 a 60 palavras). A "fala" é o que se ouve; "texto_tela" é curto (até 12 palavras ou uma conta).',
  'Cálculos: escreva a conta completa no texto_tela no formato "10 mg/kg × 12 kg = 120 mg", com unidades, um passo por trecho. O sistema confere cada conta.',
  '"fontes": os códigos das fontes que sustentam o trecho (S… da pesquisa, R… ou M1 do professor). Trecho de abertura ou transição pode ficar sem fonte.',
  'Inclua de 3 a 5 exercícios de múltipla escolha ao final, baseados no conteúdo.',
].join('\n');

export const scriptPrompt = (b: LessonBrief, plan: LessonPlan, research: string) => [
  brief(b),
  `\nPlano aprovado da aula:\n${JSON.stringify(plan, null, 1)}`,
  `\nMaterial científico (fontes S1, S2…):\n${research}`,
  teacherSources(b) ? `\n${teacherSources(b)}` : '',
  `\nTamanho: cerca de ${b.duration_min * WORDS_PER_MINUTE} palavras de "fala" no total, distribuídas pelos capítulos conforme os minutos do plano.`,
].join('\n');

// ---- Etapa 5: revisão técnica -----------------------------------------------------------------
export const REVIEW_SYSTEM = [
  'Você é revisor científico sênior em medicina veterinária. Revise o roteiro de uma videoaula antes de ele ir ao professor.',
  'Procure: erros conceituais, informações desatualizadas, afirmações sem sustentação nas fontes, doses/protocolos/unidades incorretos ou perigosos, contas erradas, incoerências entre trechos, generalizações indevidas entre espécies (cão x gato), e falhas didáticas graves.',
  'Não reescreva o roteiro. Aponte cada problema no trecho (código como c2t3) com uma sugestão objetiva.',
  'Não invente referências para corrigir: se faltar fonte, diga que falta.',
  'Responda SOMENTE com JSON: {"resumo": "...", "problemas": [{"trecho": "c1t2", "gravidade": "alta|media|baixa", "tipo": "conteudo|dose|calculo|unidade|evidencia|coerencia|didatica", "descricao": "...", "sugestao": "..."}]}',
  'Gravidade alta = pode levar a erro clínico ou está factualmente errado.',
].join('\n');

export const reviewPrompt = (b: LessonBrief, scriptText: string, research: string) => [
  brief(b), `\nRoteiro (cada trecho tem seu código entre colchetes):\n${scriptText}`, `\nFontes disponíveis:\n${research.slice(0, 40000)}`, teacherSources(b) ? `\n${teacherSources(b).slice(0, 10000)}` : '',
].join('\n');

export function fixPrompt(previous: string, error: string) {
  return `Sua resposta anterior não pôde ser usada: ${error}\n\nDevolva o MESMO conteúdo corrigido, SOMENTE como objeto JSON válido no formato pedido.\n\nResposta anterior:\n${previous.slice(0, 60000)}`;
}

export type { LessonScript };
