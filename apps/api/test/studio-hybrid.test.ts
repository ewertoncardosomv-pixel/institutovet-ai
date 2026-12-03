import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { downloadHeyGenMedia, renderHybridLessonVideo } from '../src/studio/hybrid.js';

test('download HeyGen aceita apenas HTTPS em domínios oficiais e valida tipo/tamanho', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'iv-heygen-download-'));
  try {
    const destination = path.join(root, 'avatar.mp4');
    const fakeFetch: typeof fetch = async () => new Response(new Uint8Array(2048), { status: 200, headers: { 'content-type': 'video/mp4', 'content-length': '2048' } });
    const result = await downloadHeyGenMedia({ url: 'https://files.heygen.ai/signed/video.mp4', destination, fetchFn: fakeFetch });
    assert.equal(result.bytes, 2048);
    assert.equal((await readFile(destination)).length, 2048);
    await assert.rejects(downloadHeyGenMedia({ url: 'http://files.heygen.ai/video.mp4', destination: path.join(root, 'bad.mp4'), fetchFn: fakeFetch }), /HTTPS autorizado/);
    await assert.rejects(downloadHeyGenMedia({ url: 'https://heygen.ai.evil.example/video.mp4', destination: path.join(root, 'evil.mp4'), fetchFn: fakeFetch }), /HTTPS autorizado/);
    const wrongType: typeof fetch = async () => new Response('not video', { status: 200, headers: { 'content-type': 'text/html' } });
    await assert.rejects(downloadHeyGenMedia({ url: 'https://cdn.heygen.com/video.mp4', destination: path.join(root, 'html.mp4'), fetchFn: wrongType }), /Tipo de mídia inesperado/);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('composição híbrida gera MP4 1920x1080 com avatar 40% e slides 60%', async (t) => {
  const check = spawnSync('ffmpeg', ['-version'], { stdio: 'ignore' });
  if (check.error || check.status !== 0) { t.skip('FFmpeg não está instalado neste ambiente.'); return; }
  const root = await mkdtemp(path.join(os.tmpdir(), 'iv-hybrid-render-'));
  try {
    const lessonId = 'hybrid-test'; const dir = path.join(root, lessonId); await mkdir(dir);
    const avatar = path.join(dir, 'avatar.mp4');
    const generated = spawnSync('ffmpeg', ['-y','-hide_banner','-loglevel','error','-f','lavfi','-i','color=c=blue:s=640x360:r=30:d=1','-f','lavfi','-i','sine=frequency=440:duration=1','-shortest','-c:v','libx264','-pix_fmt','yuv420p','-c:a','aac',avatar], { encoding: 'utf8' });
    if (generated.status !== 0) { t.skip(`FFmpeg não conseguiu criar mídia de teste: ${generated.stderr}`); return; }
    const svg1 = '<svg xmlns="http://www.w3.org/2000/svg" width="1920" height="1080"><rect width="1920" height="1080" fill="#123d68"/></svg>';
    const svg2 = '<svg xmlns="http://www.w3.org/2000/svg" width="1920" height="1080"><rect width="1920" height="1080" fill="#285c42"/></svg>';
    await writeFile(path.join(dir, 'slide1.svg'), svg1); await writeFile(path.join(dir, 'slide2.svg'), svg2);
    const result = await renderHybridLessonVideo({ root, lessonId, avatarVideoPath: `${lessonId}/avatar.mp4`, avatarDurationMs: 1000,
      scenes: [{ sequence: 1, visualPath: `${lessonId}/slide1.svg`, audioDurationMs: 600 }, { sequence: 2, visualPath: `${lessonId}/slide2.svg`, audioDurationMs: 400 }], timeoutMs: 30_000 });
    const output = path.join(root, result.videoPath); const video = await readFile(output);
    assert.ok(video.length > 10_000);
    assert.equal(result.resolution, '1920x1080'); assert.equal(result.layout, '40/60'); assert.equal(result.sceneCount, 2);
    const probe = spawnSync('ffprobe', ['-v','error','-select_streams','v:0','-show_entries','stream=width,height','-of','csv=s=x:p=0',output], { encoding: 'utf8' });
    assert.equal(probe.status, 0); assert.match(probe.stdout.trim(), /^1920x1080$/);
  } finally { await rm(root, { recursive: true, force: true }); }
});
