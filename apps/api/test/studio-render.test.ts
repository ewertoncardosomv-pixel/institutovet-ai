import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { buildSceneSubtitles, renderLessonVideo } from '../src/studio/render.js';
import { pcm16ToWav } from '../src/studio/tts.js';

test('legendas SRT são sequenciais e respeitam a duração acumulada das cenas', () => {
  const srt = buildSceneSubtitles([
    { narrationText: 'Primeira cena de teste.', audioDurationMs: 4000 },
    { narrationText: 'Segunda cena de teste.', audioDurationMs: 3000 },
  ]);
  assert.match(srt, /1\n00:00:00,000 -->/);
  assert.match(srt, /00:00:04,000 -->/);
  assert.match(srt, /Segunda cena de teste\./);
  assert.ok(srt.endsWith('\n'));
});

test('legendas dividem falas longas em trechos legíveis', () => {
  const text = 'Esta é uma fala didática extensa que deve ser dividida em mais de uma legenda para facilitar a leitura do aluno durante a videoaula.';
  const srt = buildSceneSubtitles([{ narrationText: text, audioDurationMs: 8000 }]);
  assert.equal((srt.match(/\n\d{2}:\d{2}:\d{2},\d{3} -->/g) ?? []).length, 2);
});

test('FFmpeg monta uma cena Full HD e salva MP4 e SRT', async (t) => {
  const check = spawnSync('ffmpeg', ['-version'], { stdio: 'ignore' });
  if (check.error || check.status !== 0) { t.skip('FFmpeg não está instalado neste ambiente.'); return; }
  const root = await mkdtemp(path.join(os.tmpdir(), 'institutovet-render-'));
  try {
    const lessonId = 'lesson-test'; const dir = path.join(root, lessonId); await mkdir(dir);
    const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="1920" height="1080"><rect width="1920" height="1080" fill="#123d68"/></svg>';
    await writeFile(path.join(dir, 'slide.svg'), svg);
    const pcm = Buffer.alloc(24_000 * 2); // 0,5 s de silêncio PCM mono 16-bit / 24 kHz.
    await writeFile(path.join(dir, 'voice.wav'), pcm16ToWav(pcm));
    const result = await renderLessonVideo({ root, lessonId, scenes: [{ id: 'scene1', sequence: 1, narrationText: 'Teste de montagem.', audioPath: `${lessonId}/voice.wav`, visualPath: `${lessonId}/slide.svg`, audioDurationMs: 500 }], timeoutMs: 30_000 });
    const video = await readFile(path.join(root, result.videoPath));
    const subtitles = await readFile(path.join(root, result.subtitlePath), 'utf8');
    assert.ok(video.length > 1000);
    assert.match(subtitles, /Teste de montagem\./);
    assert.equal(result.sceneCount, 1);
    assert.equal(result.durationMs, 500);
  } finally { await rm(root, { recursive: true, force: true }); }
});
