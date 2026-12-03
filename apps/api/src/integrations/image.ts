/** Geração de imagem com IA (OpenAI). A chave vem só do .env, nunca do navegador. */
import OpenAI from 'openai';

export type ImageGenerator = (prompt: string) => Promise<Buffer>;

export class ImageError extends Error {}

/** Monta o pedido a partir do tema e do texto aprovado, no formato quadrado do Instagram. */
export function buildImagePrompt(input: { topic: string; body: string; instructions: string }): string {
  const text = input.body.replace(/\s+/g, ' ').trim().slice(0, 600);
  return [
    'Ilustração quadrada para post de Instagram de uma clínica veterinária.',
    `Tema: ${input.topic}.`,
    text ? `Contexto do texto aprovado: ${text}` : '',
    input.instructions ? `Pedido adicional: ${input.instructions}` : '',
    'Estilo limpo e profissional, sem texto escrito na imagem, sem logotipos, sem pessoas identificáveis.',
  ].filter(Boolean).join('\n');
}

export function openaiImageGenerator(apiKey: string, model: string, size: '1024x1024' | '1024x1536' = '1024x1024'): ImageGenerator {
  return async (prompt) => {
    if (!apiKey) throw new ImageError('OPENAI_API_KEY não configurada no .env.');
    const client = new OpenAI({ apiKey, timeout: 120_000, maxRetries: 1 });
    const res = await client.images.generate({ model, prompt, size, n: 1 });
    const b64 = res.data?.[0]?.b64_json;
    if (!b64) throw new ImageError('A OpenAI não devolveu a imagem.');
    return Buffer.from(b64, 'base64');
  };
}
