/**
 * Extrai o primeiro objeto JSON de um texto de IA, mesmo se vier dentro de ```json ... ```
 * ou com frases antes/depois. Retorna null se não houver JSON válido.
 */
export function extractJsonObject(text: string): unknown | null {
  const candidates: string[] = [];
  const fenced = text.match(/```(?:json)?\s*([\s\S]*?)```/i);
  if (fenced?.[1]) candidates.push(fenced[1]);
  const start = text.indexOf('{');
  const end = text.lastIndexOf('}');
  if (start !== -1 && end > start) candidates.push(text.slice(start, end + 1));
  for (const c of candidates) {
    try {
      return JSON.parse(c);
    } catch { /* tenta o próximo */ }
  }
  return null;
}
