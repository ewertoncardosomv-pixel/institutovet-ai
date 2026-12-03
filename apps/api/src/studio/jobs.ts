/**
 * Trava por aula para tarefas longas (narração, montagem, download do avatar, composição).
 * Impede que dois cliques — ou duas abas — gerem a mesma narração duas vezes (custo em dobro)
 * ou que duas montagens escrevam no mesmo arquivo de vídeo ao mesmo tempo.
 */
const running = new Map<string, string>();

export class LessonBusyError extends Error {
  constructor(public readonly task: string) {
    super(`Esta aula já está com uma tarefa em andamento (${task}). Aguarde terminar.`);
  }
}

export async function withLessonLock<T>(lessonId: string, task: string, fn: () => Promise<T>): Promise<T> {
  const current = running.get(lessonId);
  if (current) throw new LessonBusyError(current);
  running.set(lessonId, task);
  try { return await fn(); } finally { running.delete(lessonId); }
}

export function lessonTask(lessonId: string): string | null {
  return running.get(lessonId) ?? null;
}
