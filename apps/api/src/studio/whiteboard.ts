import { spawn } from 'node:child_process';
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { buildSceneSubtitles, type RenderScene } from './render.js';

const TAGS = new Set(['svg','g','path','line','polyline','polygon','circle','ellipse','rect','text','tspan']);
const ATTRS = new Set(['xmlns','width','height','viewbox','x','y','x1','y1','x2','y2','cx','cy','r','rx','ry','d','points','fill','fill-rule','stroke','stroke-width','stroke-linecap','stroke-linejoin','stroke-dasharray','stroke-dashoffset','opacity','transform','font-size','font-family','font-weight','text-anchor','dominant-baseline']);

/** Aceita apenas SVG vetorial estático e autocontido; remove atributos desconhecidos e rejeita conteúdo ativo/externo. */
export function sanitizeWhiteboardSvg(raw: string): string {
  if (raw.length > 500_000) throw new Error('SVG muito grande (máximo 500 KB).');
  if (/<\s*(script|foreignObject|iframe|image|audio|video|use|animate|set)\b/i.test(raw) || /<!DOCTYPE|<!ENTITY|javascript:|xlink:href|\son[a-z]+\s*=/i.test(raw)) {
    throw new Error('SVG contém conteúdo ativo ou referência externa não permitida.');
  }
  const source = raw.replace(/^\s*<\?xml[^>]*\?>/i, '').trim();
  if (!/^<svg\b/i.test(source) || !/<\/svg>\s*$/i.test(source)) throw new Error('Envie um documento SVG completo.');
  const tagPattern = /<\/?([a-zA-Z][\w:-]*)([^>]*)>/g;
  let match: RegExpExecArray | null;
  while ((match = tagPattern.exec(source))) {
    const tag = match[1]!.toLowerCase();
    if (!TAGS.has(tag)) throw new Error(`Elemento SVG não permitido: ${tag}.`);
    const attrs = match[2] ?? '';
    const attrPattern = /([:\w-]+)\s*=\s*("[^"]*"|'[^']*')/g;
    const attrNames = /([:\w-]+)\s*=/g;
    let nameMatch: RegExpExecArray | null;
    while ((nameMatch = attrNames.exec(attrs))) {
      const name = nameMatch[1]!.toLowerCase();
      if (!ATTRS.has(name)) throw new Error(`Atributo SVG não permitido: ${name}.`);
    }
    let a: RegExpExecArray | null;
    while ((a = attrPattern.exec(attrs))) {
      const name = a[1]!.toLowerCase();
      const value = a[2]!.slice(1, -1);
      if (!ATTRS.has(name)) throw new Error(`Atributo SVG não permitido: ${name}.`);
      if (name === 'xmlns' && value === 'http://www.w3.org/2000/svg') continue;
      if (/[<>]|url\s*\(|javascript:|https?:|data:/i.test(value)) throw new Error(`Valor externo ou ativo não permitido em ${name}.`);
    }
  }
  const cleaned = source.replace(/\s+([:\w-]+)\s*=\s*("[^"]*"|'[^']*')/g, (whole, name: string) => ATTRS.has(name.toLowerCase()) ? whole : '');
  if (!/viewBox\s*=\s*(["'])\s*[-\d.]+[ ,]+[-\d.]+[ ,]+[\d.]+[ ,]+[\d.]+\s*\1/i.test(cleaned)) {
    throw new Error('O SVG precisa definir viewBox com largura e altura positivas.');
  }
  return cleaned;
}

function run(bin: string, args: string[], timeoutMs: number): Promise<void> {
  return new Promise((resolve, reject) => {
    const child = spawn(bin, args, { windowsHide: true, stdio: ['ignore','ignore','pipe'] });
    let stderr = '';
    child.stderr.on('data', (chunk: Buffer) => { stderr = (stderr + chunk.toString()).slice(-4000); });
    const timer = setTimeout(() => { child.kill('SIGKILL'); reject(new Error(`${bin} excedeu o tempo limite.`)); }, timeoutMs);
    child.once('error', (error) => { clearTimeout(timer); reject(new Error(`Não foi possível iniciar ${bin}: ${error.message}`)); });
    child.once('close', (code) => { clearTimeout(timer); code === 0 ? resolve() : reject(new Error(`${bin} encerrou com código ${code}: ${stderr}`)); });
  });
}

/**
 * Monta o quadro de animação sempre em 1920×1080, sobre fundo branco: o desenho aprovado entra num
 * <svg> interno com o viewBox original (ajustado sem distorcer) e é revelado da esquerda para a direita.
 * Sem isso, um SVG sem width/height seria rasterizado no tamanho padrão (100×100) e sairia borrado.
 */
export function frameSvg(svg: string, progress: number): string {
  const vb = svg.match(/viewBox\s*=\s*(["'])\s*([-\d.]+)[ ,]+([-\d.]+)[ ,]+([\d.]+)[ ,]+([\d.]+)\s*\1/i);
  const [x, y, w, h] = [Number(vb?.[2] ?? 0), Number(vb?.[3] ?? 0), Number(vb?.[4] ?? 1920), Number(vb?.[5] ?? 1080)];
  const open = svg.match(/<svg\b[^>]*>/i)?.[0] ?? '';
  const inner = svg.slice(svg.indexOf(open) + open.length).replace(/<\/svg>\s*$/i, '');
  const reveal = Math.max(0.001, w * Math.min(1, Math.max(0, progress)));
  return `<svg xmlns="http://www.w3.org/2000/svg" width="1920" height="1080" viewBox="0 0 1920 1080">` +
    `<rect x="0" y="0" width="1920" height="1080" fill="#ffffff"/>` +
    `<svg x="0" y="0" width="1920" height="1080" viewBox="${x} ${y} ${w} ${h}" preserveAspectRatio="xMidYMid meet">` +
    `<defs><clipPath id="ivReveal"><rect x="${x}" y="${y}" width="${reveal}" height="${h}"/></clipPath></defs>` +
    `<g clip-path="url(#ivReveal)">${inner}</g></svg></svg>`;
}

export interface WhiteboardScene extends RenderScene { whiteboardSvg: string }
export async function renderWhiteboardLessonVideo(input: {
  root: string; lessonId: string; scenes: WhiteboardScene[]; ffmpegPath?: string; timeoutMs?: number;
}): Promise<{ videoPath: string; subtitlePath: string; durationMs: number; sceneCount: number }> {
  if (!input.scenes.length) throw new Error('A aula não possui cenas de quadro branco.');
  const root = path.resolve(input.root); const lessonDir = path.resolve(root, input.lessonId);
  if (!lessonDir.startsWith(`${root}${path.sep}`)) throw new Error('Identificador de aula inválido.');
  const ffmpeg = input.ffmpegPath?.trim() || 'ffmpeg'; const timeout = input.timeoutMs ?? 15 * 60_000;
  await mkdir(lessonDir, { recursive: true });
  const work = path.join(lessonDir, `.whiteboard-${randomUUID()}`); await mkdir(work, { recursive: true });
  const segments: string[] = []; let durationMs = 0;
  try {
    for (const [index, scene] of input.scenes.entries()) {
      const audio = path.resolve(root, scene.audioPath);
      if (!audio.startsWith(`${root}${path.sep}`)) throw new Error('Caminho de áudio fora da pasta permitida.');
      const audioBytes = await readFile(audio);
      if (audioBytes.length < 44 || scene.audioDurationMs <= 0) throw new Error(`Áudio inválido na cena ${scene.sequence}.`);
      const sceneDir = path.join(work, `scene-${index + 1}`); await mkdir(sceneDir, { recursive: true });
      const safeSvg = sanitizeWhiteboardSvg(scene.whiteboardSvg);
      const frameCount = 24;
      for (let frame = 0; frame < frameCount; frame++) {
        const progress = (frame + 1) / frameCount;
        const svgPath = path.join(sceneDir, `frame-${String(frame).padStart(3,'0')}.svg`);
        const pngPath = path.join(sceneDir, `frame-${String(frame).padStart(3,'0')}.png`);
        await writeFile(svgPath, frameSvg(safeSvg, progress), 'utf8');
        await run(ffmpeg, ['-y','-hide_banner','-loglevel','error','-i',svgPath,'-frames:v','1','-update','1',pngPath], timeout);
      }
      const segment = path.join(work, `segment-${String(index + 1).padStart(4,'0')}.mp4`);
      const animationSeconds = frameCount / 12;
      const hold = Math.max(0, scene.audioDurationMs / 1000 - animationSeconds);
      await run(ffmpeg, ['-y','-hide_banner','-loglevel','error','-framerate','12','-i',path.join(sceneDir,'frame-%03d.png'),'-i',audio,
        '-vf',`scale=1920:1080:force_original_aspect_ratio=decrease,pad=1920:1080:(ow-iw)/2:(oh-ih)/2:color=white,tpad=stop_mode=clone:stop_duration=${hold.toFixed(3)},format=yuv420p`,'-map','0:v:0','-map','1:a:0','-t',(scene.audioDurationMs/1000).toFixed(3),
        '-r','30','-c:v','libx264','-preset','veryfast','-c:a','aac','-b:a','192k','-shortest','-movflags','+faststart',segment], timeout);
      segments.push(segment); durationMs += scene.audioDurationMs;
    }
    const concat = path.join(work,'concat.txt');
    await writeFile(concat, segments.map((p) => `file '${p.replaceAll("'", "'\\''")}'`).join('\n'),'utf8');
    const videoName = `aula-${input.lessonId}.mp4`; const srtName = `aula-${input.lessonId}.srt`;
    const videoFull = path.join(lessonDir,videoName); const srtFull = path.join(lessonDir,srtName);
    await run(ffmpeg,['-y','-hide_banner','-loglevel','error','-f','concat','-safe','0','-i',concat,'-c','copy','-movflags','+faststart',videoFull],timeout);
    await writeFile(srtFull,buildSceneSubtitles(input.scenes),'utf8');
    return { videoPath:path.join(input.lessonId,videoName), subtitlePath:path.join(input.lessonId,srtName), durationMs, sceneCount:input.scenes.length };
  } finally { await rm(work,{recursive:true,force:true}); }
}
