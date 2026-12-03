/** Narração por voz sintética da OpenAI. A chave vem só do .env. Devolve WAV (PCM 16-bit), que o FFmpeg lê direto. */
import OpenAI from 'openai';

export type SpeechSynthesizer = (text: string) => Promise<Buffer>;

export function openaiSpeechSynthesizer(apiKey: string, model: string, voice: string): SpeechSynthesizer {
  return async (text) => {
    if (!apiKey) throw new Error('OPENAI_API_KEY não configurada no .env.');
    const client = new OpenAI({ apiKey, timeout: 120_000, maxRetries: 1 });
    const res = await client.audio.speech.create({ model, voice, input: text, response_format: 'wav' });
    const buf = Buffer.from(await res.arrayBuffer());
    if (buf.length < 44) throw new Error('A OpenAI não devolveu áudio para a narração.');
    return buf;
  };
}
