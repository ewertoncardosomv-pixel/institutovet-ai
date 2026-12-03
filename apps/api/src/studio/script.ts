/**
 * Formato fixo do plano de aula e do roteiro. A IA devolve JSON; o sistema valida e só aceita o que
 * estiver no formato. Tudo o que vem depois (cenas, narração, legendas) parte deste roteiro.
 */
import { z } from 'zod';

export const WORDS_PER_MINUTE = 140;   // ritmo de narração em português, pausado (aula)

export const VISUAL_TYPES = ['slide', 'imagem', 'quadro', 'formula', 'esquema', 'avatar'] as const;
export type VisualType = (typeof VISUAL_TYPES)[number];

const str = (max: number) => z.string().trim().max(max);

export const planSchema = z.object({
  titulo: str(200).min(3),
  publico: str(500).default(''),
  objetivos: z.array(str(400).min(3)).min(1).max(12),
  capitulos: z.array(z.object({
    titulo: str(200).min(2),
    objetivo: str(500).default(''),
    minutos: z.number().positive().max(60),
    pontos: z.array(str(500)).max(20).default([]),
  })).min(1).max(20),
});
export type LessonPlan = z.infer<typeof planSchema>;

export const segmentSchema = z.object({
  fala: str(4000).min(1),                                  // o que a narração diz
  visual: z.object({
    tipo: z.enum(VISUAL_TYPES),
    descricao: str(1000).default(''),                      // o que aparece na tela
    texto_tela: str(600).default(''),                      // texto escrito na tela (título, tópicos)
    formula: str(600).default(''),                         // fórmula em LaTeX, quando houver
  }),
  fontes: z.array(str(10)).max(12).default([]),            // códigos S1, S2… (busca) ou R1, R2… (professor)
});
export type Segment = z.infer<typeof segmentSchema>;

export const scriptSchema = z.object({
  titulo: str(200).min(3),
  capitulos: z.array(z.object({
    titulo: str(200).min(2),
    trechos: z.array(segmentSchema).min(1).max(60),
  })).min(1).max(20),
  exercicios: z.array(z.object({
    pergunta: str(1000).min(3),
    alternativas: z.array(str(400)).max(6).default([]),
    resposta: str(1000).min(1),
    explicacao: str(1500).default(''),
  })).max(20).default([]),
});
export type LessonScript = z.infer<typeof scriptSchema>;

export class FormatError extends Error {}

/** Extrai o primeiro objeto JSON da resposta (a IA às vezes envolve em ```json ... ```). */
export function extractJson(text: string): unknown {
  const fenced = /```(?:json)?\s*([\s\S]*?)```/i.exec(text);
  const body = fenced ? fenced[1]! : text;
  const start = body.indexOf('{');
  const end = body.lastIndexOf('}');
  if (start < 0 || end <= start) throw new FormatError('A resposta não trouxe um objeto JSON.');
  try {
    return JSON.parse(body.slice(start, end + 1));
  } catch (e) {
    throw new FormatError(`JSON inválido: ${(e as Error).message}`);
  }
}

export function parseWith<T>(schema: z.ZodType<T>, text: string): T {
  const r = schema.safeParse(extractJson(text));
  if (!r.success) {
    const first = r.error.issues.slice(0, 5).map((i) => `${i.path.join('.') || '(raiz)'}: ${i.message}`).join('; ');
    throw new FormatError(`Fora do formato esperado — ${first}`);
  }
  return r.data;
}

export const countWords = (t: string) => (t.trim() ? t.trim().split(/\s+/).length : 0);

export function narrationWords(s: LessonScript): number {
  return s.capitulos.reduce((a, c) => a + c.trechos.reduce((b, t) => b + countWords(t.fala), 0), 0);
}

/** Identificador estável de um trecho para referência na revisão: c1t3 = capítulo 1, trecho 3. */
export const segmentId = (c: number, t: number) => `c${c + 1}t${t + 1}`;

export function* segments(s: LessonScript): Generator<{ id: string; chapter: string; seg: Segment }> {
  for (const [ci, c] of s.capitulos.entries()) for (const [ti, t] of c.trechos.entries()) yield { id: segmentId(ci, ti), chapter: c.titulo, seg: t };
}

/** Versão em texto corrido para a revisão pela IA e para exportar. */
export function scriptToText(s: LessonScript): string {
  const out: string[] = [`# ${s.titulo}`];
  for (const [ci, c] of s.capitulos.entries()) {
    out.push(`\n## ${ci + 1}. ${c.titulo}`);
    for (const [ti, t] of c.trechos.entries()) {
      out.push(`\n[${segmentId(ci, ti)}] (${t.visual.tipo}) ${t.fala}`);
      if (t.visual.texto_tela) out.push(`  Na tela: ${t.visual.texto_tela}`);
      if (t.visual.formula) out.push(`  Fórmula: ${t.visual.formula}`);
      if (t.visual.descricao) out.push(`  Visual: ${t.visual.descricao}`);
      if (t.fontes.length) out.push(`  Fontes: ${t.fontes.join(', ')}`);
    }
  }
  if (s.exercicios.length) {
    out.push('\n## Exercícios');
    s.exercicios.forEach((e, i) => out.push(`${i + 1}. ${e.pergunta}${e.alternativas.length ? ` (${e.alternativas.join(' | ')})` : ''} → ${e.resposta}${e.explicacao ? ` — ${e.explicacao}` : ''}`));
  }
  return out.join('\n');
}
