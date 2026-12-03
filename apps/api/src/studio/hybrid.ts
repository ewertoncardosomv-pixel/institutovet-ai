import { spawn } from 'node:child_process';
import { createWriteStream } from 'node:fs';
import { mkdir, readFile, rm, stat } from 'node:fs/promises';
import { pipeline } from 'node:stream/promises';
import { Readable } from 'node:stream';
import path from 'node:path';
import { randomUUID } from 'node:crypto';

const MAX_VIDEO_BYTES = 1024 * 1024 * 1024;
const ALLOWED_MEDIA_HOSTS = ['heygen.com', 'heygen.ai'];

function trustedHeyGenUrl(raw: string): URL {
  let url: URL;
  try { url = new URL(raw); } catch { throw new Error('HeyGen retornou uma URL de vídeo inválida.'); }
  const host = url.hostname.toLowerCase();
  if (url.protocol !== 'https:' || url.username || url.password || !ALLOWED_MEDIA_HOSTS.some((domain) => host === domain || host.endsWith(`.${domain}`))) {
    throw new Error('A URL de mídia não pertence a um domínio HTTPS autorizado do HeyGen.');
  }
  return url;
}

/** Baixa somente uma URL retornada pela API HeyGen, sem seguir redirecionamentos para domínios externos. */
export async function downloadHeyGenMedia(input: {
  url: string; destination: string; fetchFn?: typeof fetch; maxBytes?: number;
}): Promise<{ bytes: number; contentType: string }> {
  const fetchFn = input.fetchFn ?? fetch;
  const maxBytes = input.maxBytes ?? MAX_VIDEO_BYTES;
  let current = trustedHeyGenUrl(input.url);
  let response: Response | undefined;
  for (let attempt = 0; attempt <= 3; attempt++) {
    response = await fetchFn(current, { redirect: 'manual', signal: AbortSignal.timeout(120_000) });
    if ([301, 302, 303, 307, 308].includes(response.status)) {
      const location = response.headers.get('location');
      if (!location || attempt === 3) throw new Error('Redirecionamento de mídia inválido ou excessivo.');
      current = trustedHeyGenUrl(new URL(location, current).toString());
      continue;
    }
    break;
  }
  if (!response?.ok || !response.body) throw new Error(`Falha ao baixar vídeo do HeyGen (HTTP ${response?.status ?? 'desconhecido'}).`);
  const contentType = (response.headers.get('content-type') ?? '').split(';', 1)[0]?.trim().toLowerCase() ?? '';
  if (!['video/mp4', 'application/octet-stream', 'binary/octet-stream'].includes(contentType)) throw new Error(`Tipo de mídia inesperado: ${contentType || 'não informado'}.`);
  const declared = Number(response.headers.get('content-length') ?? 0);
  if (declared > maxBytes) throw new Error('O vídeo excede o limite de armazenamento de 1 GB.');
  await mkdir(path.dirname(input.destination), { recursive: true });
  let bytes = 0;
  const source = Readable.fromWeb(response.body as import('node:stream/web').ReadableStream);
  source.on('data', (chunk: Buffer) => {
    bytes += chunk.length;
    if (bytes > maxBytes) source.destroy(new Error('O vídeo excedeu o limite de armazenamento de 1 GB.'));
  });
  try {
    await pipeline(source, createWriteStream(input.destination, { flags: 'wx' }));
  } catch (error) {
    await rm(input.destination, { force: true });
    throw error;
  }
  if (bytes < 1024) { await rm(input.destination, { force: true }); throw new Error('O arquivo baixado é pequeno demais para ser um vídeo válido.'); }
  return { bytes, contentType };
}

function run(bin: string, args: string[], timeoutMs: number): Promise<void> {
  return new Promise((resolve, reject) => {
    const child = spawn(bin, args, { windowsHide: true, stdio: ['ignore', 'ignore', 'pipe'] });
    let stderr = '';
    child.stderr.on('data', (chunk: Buffer) => { stderr = (stderr + chunk.toString()).slice(-4000); });
    const timer = setTimeout(() => { child.kill('SIGKILL'); reject(new Error('A composição híbrida excedeu o tempo limite.')); }, timeoutMs);
    child.once('error', (error) => { clearTimeout(timer); reject(new Error(`Não foi possível iniciar FFmpeg: ${error.message}`)); });
    child.once('close', (code) => { clearTimeout(timer); if (code === 0) resolve(); else reject(new Error(`FFmpeg falhou (${code}): ${stderr}`)); });
  });
}

function safePath(root: string, relative: string): string {
  const base = path.resolve(root); const full = path.resolve(base, relative);
  if (!full.startsWith(`${base}${path.sep}`)) throw new Error('Caminho de mídia fora da pasta permitida.');
  return full;
}

/** Compõe o vídeo do professor à esquerda (40%) e os slides à direita (60%), sincronizando pela duração do avatar. */
export async function renderHybridLessonVideo(input: {
  root: string; lessonId: string; avatarVideoPath: string; avatarDurationMs: number;
  scenes: { sequence: number; visualPath: string; audioDurationMs: number }[];
  ffmpegPath?: string; timeoutMs?: number;
}): Promise<{ videoPath: string; durationMs: number; sceneCount: number; resolution: '1920x1080'; layout: '40/60' }> {
  if (!input.scenes.length) throw new Error('A aula híbrida não possui slides.');
  if (!Number.isFinite(input.avatarDurationMs) || input.avatarDurationMs < 1000) throw new Error('A duração do vídeo do avatar é inválida.');
  const root = path.resolve(input.root); const lessonDir = path.resolve(root, input.lessonId);
  if (!lessonDir.startsWith(`${root}${path.sep}`)) throw new Error('Identificador de aula inválido.');
  const avatar = safePath(root, input.avatarVideoPath);
  const avatarStat = await stat(avatar);
  if (avatarStat.size < 1024) throw new Error('O vídeo do avatar não parece válido.');
  if (input.avatarDurationMs < input.scenes.length * 500) throw new Error('O vídeo do avatar é curto demais para distribuir todas as cenas com duração mínima legível.');
  const totalSource = input.scenes.reduce((sum, scene) => sum + scene.audioDurationMs, 0);
  if (input.scenes.some((scene) => !Number.isFinite(scene.audioDurationMs) || scene.audioDurationMs <= 0) || totalSource <= 0) throw new Error('A duração real das cenas está ausente ou inválida.');
  const ffmpeg = input.ffmpegPath?.trim() || 'ffmpeg'; const timeout = input.timeoutMs ?? 15 * 60_000;
  const work = path.join(lessonDir, `.hybrid-${randomUUID()}`); await mkdir(work, { recursive: true });
  try {
    const slideParts: string[] = [];
    let elapsed = 0;
    for (let index = 0; index < input.scenes.length; index++) {
      const scene = input.scenes[index]!;
      const visual = safePath(root, scene.visualPath);
      const bytes = await readFile(visual);
      if (!bytes.length) throw new Error(`Slide vazio na cena ${scene.sequence}.`);
      const duration = index === input.scenes.length - 1
        ? input.avatarDurationMs - elapsed
        : Math.max(500, Math.round(input.avatarDurationMs * scene.audioDurationMs / totalSource));
      elapsed += duration;
      const part = path.join(work, `slide-${String(index + 1).padStart(4, '0')}.mp4`);
      await run(ffmpeg, ['-y','-hide_banner','-loglevel','error','-loop','1','-i',visual,'-t',(duration / 1000).toFixed(3),'-vf','scale=1152:1080:force_original_aspect_ratio=increase,crop=1152:1080,setsar=1,format=yuv420p','-r','30','-an','-c:v','libx264','-preset','veryfast','-tune','stillimage',part], timeout);
      slideParts.push(part);
    }
    const concat = path.join(work, 'slides.txt');
    const concatText = slideParts.map((part) => `file '${part.replaceAll("'", "'\\''")}'`).join('\n');
    const { writeFile } = await import('node:fs/promises');
    await writeFile(concat, concatText, 'utf8');
    const slides = path.join(work, 'slides.mp4');
    await run(ffmpeg, ['-y','-hide_banner','-loglevel','error','-f','concat','-safe','0','-i',concat,'-c','copy',slides], timeout);
    const outputName = `aula-${input.lessonId}-hibrida.mp4`;
    const output = path.join(lessonDir, outputName);
    await run(ffmpeg, ['-y','-hide_banner','-loglevel','error','-i',avatar,'-i',slides,'-filter_complex','[0:v]scale=768:1080:force_original_aspect_ratio=increase,crop=768:1080,setsar=1[left];[1:v]scale=1152:1080:force_original_aspect_ratio=increase,crop=1152:1080,setsar=1[right];[left][right]hstack=inputs=2:shortest=1,format=yuv420p[v]','-map','[v]','-map','0:a:0?','-c:v','libx264','-preset','veryfast','-crf','20','-r','30','-c:a','aac','-b:a','192k','-t',(input.avatarDurationMs / 1000).toFixed(3),'-shortest','-movflags','+faststart',output], timeout);
    const outputStat = await stat(output);
    if (outputStat.size < 10_000) throw new Error('O arquivo final da aula híbrida ficou incompleto.');
    return { videoPath: path.join(input.lessonId, outputName), durationMs: input.avatarDurationMs, sceneCount: input.scenes.length, resolution: '1920x1080', layout: '40/60' };
  } finally { await rm(work, { recursive: true, force: true }); }
}
