/**
 * Comercial vertical (Reels/Shorts): até 15 segundos, 1080×1920 (9:16), com narração e imagens por cena.
 * Reaproveita o FFmpeg e o WAV da narração do Studio. Não usa avatar; o professor entra depois, com autorização.
 */
import { mkdir, rename, writeFile, rm } from 'node:fs/promises';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import type { AIProvider } from '../ai/types.js';
import type { ImageGenerator } from '../integrations/image.js';
import type { SpeechSynthesizer } from '../integrations/speech.js';
import { parseWav } from './tts.js';
import { run } from './render.js';

export const COMERCIAL_MAX_MS = 15_000;
const MAX_WORDS = 40;

const SceneSchema = z.object({
  narracao: z.string().trim().min(3).max(220),
  visual: z.string().trim().min(10).max(400),
});
const ScriptSchema = z.object({ scenes: z.array(SceneSchema).min(2).max(4) });
export type CommercialScene = z.infer<typeof SceneSchema>;

/** Monta o pedido de roteiro a partir do texto já aprovado do post. */
export function buildCommercialScriptPrompt(input: { topic: string; body: string; instructions: string }): { system: string; prompt: string } {
  return {
    system: 'Você é roteirista de comerciais curtos de uma clínica veterinária. Responda somente com JSON válido, sem texto fora do JSON.',
    prompt: [
      'Crie um roteiro de comercial vertical de no máximo 15 segundos, em português do Brasil.',
      'Use de 2 a 4 cenas. A narração de cada cena deve ser curta e falada naturalmente.',
      `O total de palavras de todas as narrações deve ficar em até ${MAX_WORDS} palavras.`,
      'Para cada cena, escreva também "visual": uma descrição em inglês de uma imagem vertical (formato 9:16), sem texto escrito na imagem, sem logotipos e sem pessoas identificáveis.',
      'Formato exato: {"scenes":[{"narracao":"...","visual":"..."}]}',
      `Tema: ${input.topic}.`,
      `Texto aprovado do post:\n${input.body.slice(0, 1500)}`,
      input.instructions ? `Pedido adicional: ${input.instructions}` : '',
    ].filter(Boolean).join('\n'),
  };
}

/** Lê o JSON da resposta da IA e confere limites (cenas, palavras). Erro claro se o formato não bater. */
export function parseCommercialScript(raw: string): CommercialScene[] {
  const start = raw.indexOf('{');
  const end = raw.lastIndexOf('}');
  if (start < 0 || end <= start) throw new Error('A IA não devolveu um roteiro em JSON.');
  let data: unknown;
  try { data = JSON.parse(raw.slice(start, end + 1)); } catch { throw new Error('O roteiro da IA veio com JSON inválido.'); }
  const parsed = ScriptSchema.safeParse(data);
  if (!parsed.success) throw new Error('O roteiro da IA não tem o formato esperado (2 a 4 cenas com narração e visual).');
  const words = parsed.data.scenes.reduce((n, s) => n + s.narracao.split(/\s+/).filter(Boolean).length, 0);
  if (words > MAX_WORDS) throw new Error(`O roteiro tem ${words} palavras; o limite para 15 segundos é ${MAX_WORDS}.`);
  return parsed.data.scenes;
}

export interface RenderCommercialScene { imagePath: string; audioPath: string; audioDurationMs: number; }

/** Monta o MP4 vertical: uma imagem por cena com a narração, cortado para 1080×1920 sem distorcer. */
export async function renderCommercialVideo(input: {
  scenes: RenderCommercialScene[]; outputPath: string; workDir: string; ffmpeg?: string; timeoutMs?: number;
}): Promise<{ durationMs: number }> {
  const total = input.scenes.reduce((n, s) => n + s.audioDurationMs, 0);
  if (!input.scenes.length) throw new Error('O comercial não tem cenas.');
  if (total > COMERCIAL_MAX_MS) throw new Error(`A narração ficou com ${Math.round(total / 1000)} segundos; o máximo é 15.`);
  const ffmpeg = input.ffmpeg?.trim() || 'ffmpeg';
  const timeout = input.timeoutMs ?? 5 * 60_000;
  await mkdir(input.workDir, { recursive: true });
  const segments: string[] = [];
  for (const [i, scene] of input.scenes.entries()) {
    const segment = path.join(input.workDir, `cena-${String(i + 1).padStart(2, '0')}.mp4`);
    const seconds = (scene.audioDurationMs / 1000).toFixed(3);
    await run(ffmpeg, ['-y', '-hide_banner', '-loglevel', 'error', '-loop', '1', '-i', scene.imagePath, '-i', scene.audioPath,
      '-map', '0:v:0', '-map', '1:a:0', '-t', seconds,
      '-vf', 'scale=1080:1920:force_original_aspect_ratio=increase,crop=1080:1920,setsar=1,format=yuv420p',
      '-c:v', 'libx264', '-preset', 'veryfast', '-tune', 'stillimage', '-r', '30',
      '-c:a', 'aac', '-b:a', '160k', '-movflags', '+faststart', segment], timeout);
    segments.push(segment);
  }
  const concatFile = path.join(input.workDir, 'concat.txt');
  await writeFile(concatFile, segments.map((p) => `file '${p.replaceAll("'", "'\\''")}'`).join('\n'), 'utf8');
  const tmpOut = path.join(input.workDir, 'comercial.mp4');
  await run(ffmpeg, ['-y', '-hide_banner', '-loglevel', 'error', '-f', 'concat', '-safe', '0', '-i', concatFile, '-c', 'copy', '-movflags', '+faststart', tmpOut], timeout);
  await rename(tmpOut, input.outputPath);
  return { durationMs: total };
}

export interface CommercialDeps {
  script: AIProvider;
  image: ImageGenerator;
  speech: SpeechSynthesizer;
}

/** Gera o comercial inteiro: roteiro → narração e imagem por cena → MP4 vertical. Devolve o caminho relativo à pasta de mídia. */
export async function generateCommercial(input: {
  deps: CommercialDeps; mediaRoot: string; postId: string; topic: string; body: string; instructions: string; ffmpeg?: string;
}): Promise<{ videoRel: string; durationMs: number; scenes: CommercialScene[] }> {
  const { system, prompt } = buildCommercialScriptPrompt({ topic: input.topic, body: input.body, instructions: input.instructions });
  const res = await input.deps.script.generate({ system, prompt, maxOutputTokens: 1200 });
  const scenes = parseCommercialScript(res.text);

  const relDir = path.join('marketing', input.postId);
  const absDir = path.join(input.mediaRoot, relDir);
  const workDir = path.join(absDir, `.comercial-${randomUUID()}`);
  await mkdir(workDir, { recursive: true });
  try {
    const rendered: RenderCommercialScene[] = [];
    for (const [i, scene] of scenes.entries()) {
      const png = await input.deps.image(`Formato vertical 9:16. ${scene.visual}`);
      const imagePath = path.join(workDir, `imagem-${i + 1}.png`);
      await writeFile(imagePath, png);
      const wav = await input.deps.speech(scene.narracao);
      const audioPath = path.join(workDir, `narracao-${i + 1}.wav`);
      await writeFile(audioPath, wav);
      rendered.push({ imagePath, audioPath, audioDurationMs: parseWav(wav).durationMs });
    }
    const name = `comercial-${Date.now()}.mp4`;
    const { durationMs } = await renderCommercialVideo({
      scenes: rendered, outputPath: path.join(absDir, name), workDir, ffmpeg: input.ffmpeg,
    });
    return { videoRel: path.join(relDir, name), durationMs, scenes };
  } finally {
    await rm(workDir, { recursive: true, force: true });
  }
}
