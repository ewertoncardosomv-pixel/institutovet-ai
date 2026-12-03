import test from 'node:test';
import assert from 'node:assert/strict';
import { LessonBusyError, lessonTask, withLessonLock } from '../src/studio/jobs.js';
import { stepApplies } from '../src/routes/studio.js';

test('uma aula não roda duas tarefas longas ao mesmo tempo (evita narração paga em dobro)', async () => {
  let release!: () => void;
  const first = withLessonLock('aula-1', 'narração', () => new Promise<void>((r) => { release = r; }));
  assert.equal(lessonTask('aula-1'), 'narração');
  await assert.rejects(withLessonLock('aula-1', 'montagem do vídeo', async () => 1), LessonBusyError);
  assert.equal(await withLessonLock('aula-2', 'montagem do vídeo', async () => 2), 2, 'outra aula segue livre');
  release(); await first;
  assert.equal(lessonTask('aula-1'), null);
  assert.equal(await withLessonLock('aula-1', 'montagem do vídeo', async () => 3), 3);
});

test('etapas que não fazem parte da modalidade aparecem como "não se aplica"', () => {
  assert.equal(stepApplies(10, 'ilustrada'), false);
  assert.equal(stepApplies(10, 'hibrida'), true);
  assert.equal(stepApplies(8, 'avatar'), false);
  assert.equal(stepApplies(8, 'hibrida'), false, 'na híbrida a voz é a do avatar');
  assert.equal(stepApplies(8, 'whiteboard'), true);
  assert.equal(stepApplies(12, 'avatar'), true);
});
