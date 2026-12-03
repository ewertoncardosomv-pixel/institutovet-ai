import { z } from 'zod';

/** true se a data AAAA-MM-DD existe no calendário (recusa 2026-02-30, que o JavaScript "corrige" para 02/03). */
export function isRealDate(d: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(d)) return false;
  const t = new Date(`${d}T00:00:00Z`);
  return !Number.isNaN(t.getTime()) && t.toISOString().slice(0, 10) === d;
}

/** Data no formato AAAA-MM-DD que existe de verdade. */
export const isoDate = z.string().refine(isRealDate, 'Data inválida.');
