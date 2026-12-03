import type { LessonScript } from './script.js';
import { countWords } from './script.js';

export interface SceneDraft {
  chapterIndex: number;
  segmentIndex: number;
  sequence: number;
  narrationText: string;
  visualType: string;
  visualDescription: string;
  screenText: string;
  formula: string;
  sourceCodes: string[];
  estimatedSeconds: number;
}

/** Converte roteiro aprovado em cenas. Não chama IA nem altera o roteiro original. */
export function createSceneDrafts(script: LessonScript, wordsPerMinute = 140): SceneDraft[] {
  if (!Number.isInteger(wordsPerMinute) || wordsPerMinute < 60 || wordsPerMinute > 220) {
    throw new Error('Ritmo de narração inválido.');
  }
  const drafts: SceneDraft[] = [];
  for (const [chapterIndex, chapter] of script.capitulos.entries()) {
    for (const [segmentIndex, segment] of chapter.trechos.entries()) {
      const estimatedSeconds = Math.max(1, Math.ceil(countWords(segment.fala) * 60 / wordsPerMinute));
      drafts.push({
        chapterIndex,
        segmentIndex,
        sequence: drafts.length + 1,
        narrationText: segment.fala,
        visualType: segment.visual.tipo,
        visualDescription: segment.visual.descricao,
        screenText: segment.visual.texto_tela,
        formula: segment.visual.formula,
        sourceCodes: [...segment.fontes],
        estimatedSeconds,
      });
    }
  }
  return drafts;
}
