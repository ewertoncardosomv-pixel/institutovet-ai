import { spawn } from 'node:child_process';
import { mkdir, readFile, writeFile, rm } from 'node:fs/promises';
import path from 'node:path';
import { randomUUID } from 'node:crypto';

export interface RenderScene {
  id: string; sequence: number; narrationText: string; audioPath: string; visualPath: string; audioDurationMs: number;
}
export interface RenderResult { videoPath: string; subtitlePath: string; durationMs: number; sceneCount: number; }

function safeMediaPath(root: string, relative: string): string {
  const base = path.resolve(root); const full = path.resolve(base, relative);
  if (!full.startsWith(`${base}${path.sep}`)) throw new Error('Caminho de mídia fora da pasta permitida.');
  return full;
}
export function run(bin: string, args: string[], timeoutMs: number): Promise<void> {
  return new Promise((resolve, reject) => {
    const child = spawn(bin, args, { windowsHide: true, stdio: ['ignore', 'ignore', 'pipe'] });
    let stderr = '';
    child.stderr.on('data', (chunk: Buffer) => { stderr = (stderr + chunk.toString()).slice(-5000); });
    const timer = setTimeout(() => { child.kill('SIGKILL'); reject(new Error(`FFmpeg excedeu ${Math.round(timeoutMs / 1000)} segundos.`)); }, timeoutMs);
    child.once('error', (err) => { clearTimeout(timer); reject(new Error(`Não foi possível iniciar FFmpeg (${bin}): ${err.message}`)); });
    child.once('close', (code) => { clearTimeout(timer); if (code === 0) resolve(); else reject(new Error(`FFmpeg encerrou com código ${code}: ${stderr}`)); });
  });
}
function srtTime(ms: number): string {
  const n = Math.max(0, Math.floor(ms)); const h = Math.floor(n / 3_600_000); const m = Math.floor(n / 60_000) % 60;
  const s = Math.floor(n / 1000) % 60; const milli = n % 1000;
  return `${String(h).padStart(2,'0')}:${String(m).padStart(2,'0')}:${String(s).padStart(2,'0')},${String(milli).padStart(3,'0')}`;
}
function captionChunks(text: string, max = 72): string[] {
  const words = text.trim().split(/\s+/).filter(Boolean); const chunks: string[] = []; let line = '';
  for (const word of words) { const next = line ? `${line} ${word}` : word; if (next.length > max && line) { chunks.push(line); line = word; } else line = next; }
  if (line) chunks.push(line); return chunks;
}
export function buildSceneSubtitles(scenes: Pick<RenderScene,'narrationText'|'audioDurationMs'>[]): string {
  const cues: string[] = []; let index = 1; let offset = 0;
  for (const scene of scenes) {
    const chunks = captionChunks(scene.narrationText); const duration = scene.audioDurationMs;
    chunks.forEach((chunk, i) => {
      const start = offset + Math.floor(duration * i / chunks.length);
      const end = offset + Math.max(Math.floor(duration * (i + 1) / chunks.length), Math.floor(duration * i / chunks.length) + 500);
      cues.push(`${index++}\n${srtTime(start)} --> ${srtTime(Math.min(offset + duration, end))}\n${chunk}`);
    });
    offset += duration;
  }
  return `${cues.join('\n\n')}\n`;
}

/** Monta um MP4 1080p com uma cena por slide e áudio real; não usa shell nem concatena caminhos não validados. */
export async function renderLessonVideo(input: {
  root: string; lessonId: string; scenes: RenderScene[]; ffmpegPath?: string; timeoutMs?: number;
}): Promise<RenderResult> {
  if (!input.scenes.length) throw new Error('A aula não possui cenas.');
  const root = path.resolve(input.root); const lessonDir = path.resolve(root, input.lessonId);
  if (!lessonDir.startsWith(`${root}${path.sep}`)) throw new Error('Identificador de aula inválido.');
  const ffmpeg = input.ffmpegPath?.trim() || 'ffmpeg'; const timeout = input.timeoutMs ?? 15 * 60_000;
  await mkdir(lessonDir, { recursive: true });
  const workDir = path.join(lessonDir, `.render-${randomUUID()}`); await mkdir(workDir, { recursive: true });
  const segments: string[] = []; let totalDuration = 0;
  try {
    for (const [i, scene] of input.scenes.entries()) {
      const visual = safeMediaPath(root, scene.visualPath); const audio = safeMediaPath(root, scene.audioPath);
      const [visualStat, audioStat] = await Promise.all([readFile(visual), readFile(audio)]);
      if (!visualStat.length || audioStat.length < 44) throw new Error(`Mídia vazia ou inválida na cena ${scene.sequence}.`);
      const segment = path.join(workDir, `scene-${String(i + 1).padStart(4,'0')}.mp4`);
      await run(ffmpeg, ['-y','-hide_banner','-loglevel','error','-loop','1','-i',visual,'-i',audio,'-map','0:v:0','-map','1:a:0','-vf','scale=1920:1080:force_original_aspect_ratio=decrease,pad=1920:1080:(ow-iw)/2:(oh-ih)/2,format=yuv420p','-c:v','libx264','-preset','veryfast','-tune','stillimage','-r','30','-c:a','aac','-b:a','192k','-shortest','-movflags','+faststart',segment], timeout);
      segments.push(segment); totalDuration += scene.audioDurationMs;
    }
    const concatFile = path.join(workDir, 'concat.txt');
    await writeFile(concatFile, segments.map((p) => `file '${p.replaceAll("'", "'\\''")}'`).join('\n'), 'utf8');
    const videoName = `aula-${input.lessonId}.mp4`; const subtitleName = `aula-${input.lessonId}.srt`;
    const videoFull = path.join(lessonDir, videoName); const subtitleFull = path.join(lessonDir, subtitleName);
    await run(ffmpeg, ['-y','-hide_banner','-loglevel','error','-f','concat','-safe','0','-i',concatFile,'-c','copy','-movflags','+faststart',videoFull], timeout);
    await writeFile(subtitleFull, buildSceneSubtitles(input.scenes), 'utf8');
    return { videoPath: path.join(input.lessonId, videoName), subtitlePath: path.join(input.lessonId, subtitleName), durationMs: totalDuration, sceneCount: input.scenes.length };
  } finally { await rm(workDir, { recursive: true, force: true }); }
}
