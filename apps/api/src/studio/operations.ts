import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { readdir, stat } from 'node:fs/promises';
import path from 'node:path';

export function estimateTtsCost(seconds: number, usdPerMinute: number): number {
  if (!Number.isFinite(seconds) || seconds < 0 || !Number.isFinite(usdPerMinute) || usdPerMinute < 0) {
    throw new Error('Duração e preço devem ser números não negativos.');
  }
  return Math.round((seconds / 60) * usdPerMinute * 1_000_000) / 1_000_000;
}

export function budgetExceeded(projected: number, limit: number | null): boolean {
  return limit !== null && projected > limit;
}

export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return '—';
  if (bytes < 1024) return `${bytes} B`;
  const units = ['KB', 'MB', 'GB', 'TB', 'PB'];
  let value = bytes / 1024; let index = 0;
  while (value >= 1024 && index < units.length - 1) { value /= 1024; index += 1; }
  return `${value.toFixed(2)} ${units[index]}`;
}

export async function scanDirectory(root: string): Promise<{ files: number; bytes: number }> {
  let files = 0; let bytes = 0;
  // Backups reaproveitam arquivos iguais por link físico: o mesmo conteúdo só conta uma vez no espaço ocupado.
  const seen = new Set<string>();
  async function walk(dir: string): Promise<void> {
    for (const entry of await readdir(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isSymbolicLink()) continue;
      if (entry.isDirectory()) await walk(full);
      else if (entry.isFile()) {
        const info = await stat(full); files += 1;
        const key = `${info.dev}:${info.ino}`;
        if (info.ino === 0 || !seen.has(key)) { seen.add(key); bytes += info.size; }
      }
    }
  }
  try { await walk(root); } catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; }
  return { files, bytes };
}

export async function sha256File(file: string): Promise<string> {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(file)) hash.update(chunk as Buffer);
  return hash.digest('hex');
}
