import test from 'node:test';
import assert from 'node:assert/strict';
import { sanitizeWhiteboardSvg } from '../src/studio/whiteboard.js';

const valid = `<svg xmlns="http://www.w3.org/2000/svg" width="1920" height="1080" viewBox="0 0 1920 1080"><g fill="none" stroke="#123456" stroke-width="8"><path d="M 100 100 L 500 500"/></g></svg>`;

test('aceita SVG vetorial simples autocontido e preserva desenho', () => {
  const result = sanitizeWhiteboardSvg(valid);
  assert.match(result, /<path/);
  assert.match(result, /viewBox=/);
});

test('rejeita script, foreignObject e conteúdo remoto', () => {
  assert.throws(() => sanitizeWhiteboardSvg(valid.replace('</svg>', '<script>alert(1)</script></svg>')), /conteúdo ativo/);
  assert.throws(() => sanitizeWhiteboardSvg(valid.replace('<g ', '<foreignObject ')), /conteúdo ativo ou referência externa não permitida|Elemento SVG não permitido/);
  assert.throws(() => sanitizeWhiteboardSvg(valid.replace('#123456', 'url(https://example.com/a.svg)')), /externo ou ativo/);
});

test('rejeita atributos não permitidos mesmo sem aspas', () => {
  assert.throws(() => sanitizeWhiteboardSvg(valid.replace('<svg ', '<svg onload=alert(1) ')), /conteúdo ativo/);
  assert.throws(() => sanitizeWhiteboardSvg(valid.replace('<path ', '<path href=x ')), /Atributo SVG não permitido/);
});

test('exige viewBox e documento SVG completo', () => {
  assert.throws(() => sanitizeWhiteboardSvg('<svg><path d="M0 0"/></svg>'), /viewBox/);
  assert.throws(() => sanitizeWhiteboardSvg('<g></g>'), /documento SVG completo/);
});

import { mkdtemp, mkdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { spawnSync } from 'node:child_process';
import { renderWhiteboardLessonVideo } from '../src/studio/whiteboard.js';

test('renderiza um vídeo quadro branco real com FFmpeg quando disponível', async (t) => {
  const probe = spawnSync('ffmpeg', ['-version'], { encoding: 'utf8' });
  if (probe.error || probe.status !== 0) { t.skip('FFmpeg não está instalado neste ambiente.'); return; }
  const root = await mkdtemp(path.join(os.tmpdir(), 'iv-whiteboard-'));
  const lessonId = 'lesson-test'; const lessonDir = path.join(root, lessonId); await mkdir(lessonDir);
  try {
    const audioPath = path.join(lessonDir, 'voice.wav');
    // Sem width/height e em 4:3, como um desenho feito em outro programa: precisa sair em Full HD, sem faixas pretas.
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 800 600"><path d="M 100 100 L 700 500" stroke="#123456" stroke-width="8" fill="none"/></svg>`;
    const audio = spawnSync('ffmpeg', ['-y','-hide_banner','-loglevel','error','-f','lavfi','-i','sine=frequency=440:duration=3','-ar','24000','-ac','1',audioPath]);
    assert.equal(audio.status, 0, 'FFmpeg deve gerar áudio de teste');
    const result = await renderWhiteboardLessonVideo({
      root, lessonId, ffmpegPath: 'ffmpeg', timeoutMs: 30_000,
      scenes: [{ id:'scene-1',sequence:1,narrationText:'Teste de quadro branco.',audioPath:path.join(lessonId,'voice.wav'),visualPath:'',audioDurationMs:3000,whiteboardSvg:svg }],
    });
    const video = await stat(path.join(root,result.videoPath));
    assert.ok(video.size > 1000);
    assert.equal(result.sceneCount,1);
    assert.equal((await readFile(path.join(root,result.subtitlePath),'utf8')).includes('Teste de quadro branco.'),true);
    const probe = spawnSync('ffprobe',['-v','error','-show_entries','stream=codec_type,width,height','-of','json',path.join(root,result.videoPath)],{encoding:'utf8'});
    assert.equal(probe.status,0,'ffprobe deve ler o MP4 final');
    const streams = JSON.parse(probe.stdout).streams as {codec_type:string;width?:number;height?:number}[];
    assert.ok(streams.some((stream)=>stream.codec_type==='video'&&stream.width===1920&&stream.height===1080));
    assert.ok(streams.some((stream)=>stream.codec_type==='audio'));
    const gray = spawnSync('ffmpeg',['-v','error','-ss','2.5','-i',path.join(root,result.videoPath),'-frames:v','1','-vf','scale=16:9,format=gray','-f','rawvideo','-'],{maxBuffer:1<<20});
    const px = [...(gray.stdout as Buffer)];
    assert.equal(px.length,144);
    assert.ok(px[0]! > 200 && px[15]! > 200, `cantos do quadro devem ser brancos (veio ${px[0]}, ${px[15]})`);
  } finally { await rm(root,{recursive:true,force:true}); }
});
