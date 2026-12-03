import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';

export interface TtsResult {
  wav: Buffer;
  durationMs: number;
  mimeType: string;
}

/** Converte PCM linear 16-bit mono em WAV RIFF padrão, reproduzível nos navegadores e no FFmpeg. */
export function pcm16ToWav(pcm: Buffer, sampleRate = 24_000): Buffer {
  if (!pcm.length || pcm.length % 2 !== 0) throw new Error('O áudio PCM retornado pelo Gemini está vazio ou inválido.');
  if (!Number.isInteger(sampleRate) || sampleRate < 8_000 || sampleRate > 96_000) throw new Error('Taxa de amostragem inválida.');
  const header = Buffer.alloc(44);
  header.write('RIFF', 0); header.writeUInt32LE(36 + pcm.length, 4); header.write('WAVE', 8);
  header.write('fmt ', 12); header.writeUInt32LE(16, 16); header.writeUInt16LE(1, 20);
  header.writeUInt16LE(1, 22); header.writeUInt32LE(sampleRate, 24);
  header.writeUInt32LE(sampleRate * 2, 28); header.writeUInt16LE(2, 32);
  header.writeUInt16LE(16, 34); header.write('data', 36); header.writeUInt32LE(pcm.length, 40);
  return Buffer.concat([header, pcm]);
}

/**
 * Lê um WAV RIFF (PCM 16-bit) percorrendo os blocos, sem supor cabeçalho de 44 bytes.
 * Devolve a duração real calculada pelo bloco "data".
 */
export function parseWav(buf: Buffer): { sampleRate: number; channels: number; durationMs: number } {
  if (buf.length < 12 || buf.toString('ascii', 0, 4) !== 'RIFF' || buf.toString('ascii', 8, 12) !== 'WAVE') {
    throw new Error('O áudio recebido não é um WAV válido.');
  }
  let offset = 12; let fmt: { format: number; channels: number; rate: number; bits: number } | null = null; let dataBytes = -1;
  while (offset + 8 <= buf.length) {
    const id = buf.toString('ascii', offset, offset + 4);
    const size = buf.readUInt32LE(offset + 4);
    const body = offset + 8;
    if (id === 'fmt ' && body + 16 <= buf.length) {
      fmt = { format: buf.readUInt16LE(body), channels: buf.readUInt16LE(body + 2), rate: buf.readUInt32LE(body + 4), bits: buf.readUInt16LE(body + 14) };
    } else if (id === 'data') {
      // Geradores em fluxo podem gravar 0 ou 0xFFFFFFFF no tamanho; nesse caso vale o que existe no arquivo.
      dataBytes = size === 0 || size === 0xffffffff || body + size > buf.length ? buf.length - body : size;
      break;
    }
    offset = body + size + (size % 2);
  }
  if (!fmt || dataBytes < 0) throw new Error('O WAV recebido não tem os blocos fmt/data.');
  if (fmt.format !== 1 || fmt.bits !== 16 || fmt.channels < 1 || fmt.rate < 8_000) throw new Error('O WAV recebido não é PCM 16-bit.');
  if (dataBytes <= 0) throw new Error('O WAV recebido está vazio.');
  return { sampleRate: fmt.rate, channels: fmt.channels, durationMs: Math.round((dataBytes / (fmt.rate * fmt.channels * 2)) * 1000) };
}

/** Converte o áudio do Gemini (WAV por padrão nos modelos atuais; PCM L16 nos antigos) em WAV com a duração real. */
export function normalizeGeminiAudio(raw: Buffer, mimeType: string | undefined): TtsResult {
  if (raw.length >= 12 && raw.toString('ascii', 0, 4) === 'RIFF') {
    const info = parseWav(raw);
    return { wav: raw, durationMs: info.durationMs, mimeType: 'audio/wav' };
  }
  const mime = mimeType ?? 'audio/l16;rate=24000';
  if (!/^audio\/(?:l16|pcm)(?:;|$)/i.test(mime)) throw new Error(`Formato de áudio não suportado pelo montador: ${mime}`);
  const rate = Number(/rate=(\d+)/i.exec(mime)?.[1] ?? 24_000);
  const wav = pcm16ToWav(raw, rate);
  return { wav, durationMs: Math.round((raw.length / (rate * 2)) * 1000), mimeType: 'audio/wav' };
}

interface InteractionsResponse {
  steps?: Array<{ type?: string; content?: Array<{ type?: string; data?: string; mime_type?: string; mimeType?: string }> }>;
}

/**
 * Gera a fala de uma cena com a API oficial de TTS do Gemini (POST /v1beta/interactions,
 * formato documentado para os modelos gemini-3.x-flash-tts). A chave vai só no cabeçalho.
 */
export async function synthesizeGemini(input: {
  apiKey: string; model: string; voice: string; text: string; timeoutMs: number; style?: string; fetchFn?: typeof fetch;
}): Promise<TtsResult> {
  if (!input.apiKey) throw new Error('Gemini sem chave de API configurada.');
  const text = input.text.trim();
  if (!text) throw new Error('A cena não possui texto para narração.');
  const fetchFn = input.fetchFn ?? fetch;
  const content: Record<string, unknown> = { type: 'text', text };
  if (input.style?.trim()) content.annotations = [{ type: 'speech_metadata', style: input.style.trim() }];
  const response = await fetchFn('https://generativelanguage.googleapis.com/v1beta/interactions', {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-goog-api-key': input.apiKey },
    body: JSON.stringify({
      model: input.model,
      input: [{ type: 'user_input', content: [content] }],
      response_format: { type: 'audio' },
      generation_config: { speech_config: [{ voice: input.voice }] },
    }),
    signal: AbortSignal.timeout(input.timeoutMs),
  });
  if (!response.ok) {
    const detail = (await response.text()).slice(0, 1000);
    throw new Error(`Gemini TTS respondeu HTTP ${response.status}: ${detail}`);
  }
  const data = await response.json() as InteractionsResponse;
  const audio = (data.steps ?? [])
    .filter((s) => s.type === 'model_output')
    .flatMap((s) => s.content ?? [])
    .filter((c) => c.type === 'audio' && c.data)
    .at(-1);
  if (!audio?.data) throw new Error('Gemini TTS não retornou dados de áudio.');
  return normalizeGeminiAudio(Buffer.from(audio.data, 'base64'), audio.mime_type ?? audio.mimeType);
}

export async function saveSceneAudio(root: string, lessonId: string, sceneId: string, wav: Buffer): Promise<string> {
  const dir = path.resolve(root, lessonId);
  await mkdir(dir, { recursive: true });
  const filename = `${sceneId}.wav`;
  const full = path.resolve(dir, filename);
  if (!full.startsWith(`${dir}${path.sep}`)) throw new Error('Caminho de áudio inválido.');
  await writeFile(full, wav);
  return path.join(lessonId, filename);
}
