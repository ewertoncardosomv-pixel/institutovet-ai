/**
 * Marcações de pendência que as IAs deixam no texto e que BLOQUEIAM a aprovação de um conteúdo
 * enquanto existirem. Lista única usada pela Central de Conteúdo e pelos módulos que geram texto.
 */
export const MARKERS = [
  { key: 'fonte', label: '[FONTE NECESSÁRIA]', re: /\[FONTE NECESSÁRIA\]/g },
  { key: 'dose', label: '[CONFERIR DOSE]', re: /\[CONFERIR DOSE\]/g },
  // Aceita complemento: [INFORMAÇÃO NECESSÁRIA: preço]
  { key: 'info', label: '[INFORMAÇÃO NECESSÁRIA]', re: /\[INFORMAÇÃO NECESSÁRIA[^\]\n]{0,120}\]/g },
] as const;

export type MarkerKey = (typeof MARKERS)[number]['key'];
export type MarkerCount = Record<MarkerKey, number> & { total: number };

export function countPendingMarkers(text: string): MarkerCount {
  const out = { fonte: 0, dose: 0, info: 0, total: 0 } as MarkerCount;
  for (const m of MARKERS) {
    const n = (text.match(m.re) ?? []).length;
    out[m.key] = n;
    out.total += n;
  }
  return out;
}

/** Ex.: "2 [FONTE NECESSÁRIA] e 1 [INFORMAÇÃO NECESSÁRIA]". */
export function describePendingMarkers(c: MarkerCount): string {
  const parts = MARKERS.filter((m) => c[m.key] > 0).map((m) => `${c[m.key]} ${m.label}`);
  return parts.length <= 1 ? parts.join('') : `${parts.slice(0, -1).join(', ')} e ${parts.at(-1)}`;
}
