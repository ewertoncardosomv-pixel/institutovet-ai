import { createReadStream } from 'node:fs';
import { stat } from 'node:fs/promises';
import path from 'node:path';
import type { FastifyReply, FastifyRequest } from 'fastify';

/** Resolve um caminho relativo guardado no banco, recusando qualquer coisa fora da pasta de mídia. */
export function resolveMediaPath(root: string, relative: string): string | null {
  const base = path.resolve(root);
  const full = path.resolve(base, relative);
  return full.startsWith(`${base}${path.sep}`) ? full : null;
}

/** Interpreta o cabeçalho Range (um único intervalo de bytes). Devolve null se ausente, 'invalid' se não satisfazível. */
export function parseRange(header: string | undefined, size: number): { start: number; end: number } | null | 'invalid' {
  if (!header) return null;
  const m = /^bytes=(\d*)-(\d*)$/.exec(header.trim());
  if (!m || (m[1] === '' && m[2] === '')) return 'invalid';
  let start: number; let end: number;
  if (m[1] === '') {
    const suffix = Number(m[2]);
    if (suffix === 0) return 'invalid';
    start = Math.max(0, size - suffix); end = size - 1;
  } else {
    start = Number(m[1]); end = m[2] === '' ? size - 1 : Math.min(Number(m[2]), size - 1);
  }
  if (start > end || start >= size) return 'invalid';
  return { start, end };
}

/**
 * Envia um arquivo de mídia em fluxo, com suporte a Range (206), que o navegador usa para
 * avançar e voltar no vídeo. Não carrega o arquivo inteiro na memória.
 */
export async function sendMediaFile(req: FastifyRequest, reply: FastifyReply, root: string, relative: string, type: string, notFound: string) {
  const full = resolveMediaPath(root, relative);
  if (!full) return reply.code(400).send({ error: 'Caminho de mídia inválido.' });
  let size: number;
  try {
    const info = await stat(full);
    if (!info.isFile()) throw new Error('não é arquivo');
    size = info.size;
  } catch {
    return reply.code(404).send({ error: notFound });
  }
  reply.header('content-type', type).header('accept-ranges', 'bytes').header('cache-control', 'private, no-store');
  const range = parseRange(req.headers.range, size);
  if (range === 'invalid') return reply.code(416).header('content-range', `bytes */${size}`).send();
  if (!range) return reply.header('content-length', size).send(createReadStream(full));
  return reply.code(206)
    .header('content-range', `bytes ${range.start}-${range.end}/${size}`)
    .header('content-length', range.end - range.start + 1)
    .send(createReadStream(full, { start: range.start, end: range.end }));
}
