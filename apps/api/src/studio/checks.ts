/**
 * Conferência automática do roteiro, feita pelo sistema (não pela IA):
 * marcações pendentes, contas e unidades escritas no texto, fontes citadas e duração estimada.
 */
import { countPendingMarkers } from '../lib/markers.js';
import { WORDS_PER_MINUTE, narrationWords, segments, type LessonScript } from './script.js';

// ---- Unidades -------------------------------------------------------------------------------
// Unidade = mapa de dimensões com expoentes, já convertida para uma base (massa em mg, volume em mL,
// tempo em min). Unidades desconhecidas tornam a conta "não conferível" (não viram erro).
type Dim = Record<string, number>;
const BASE: Record<string, { dim: string; factor: number }> = {
  mcg: { dim: 'massa', factor: 0.001 }, 'µg': { dim: 'massa', factor: 0.001 }, ug: { dim: 'massa', factor: 0.001 },
  mg: { dim: 'massa', factor: 1 }, g: { dim: 'massa', factor: 1000 },
  ml: { dim: 'volume', factor: 1 }, l: { dim: 'volume', factor: 1000 },
  min: { dim: 'tempo', factor: 1 }, h: { dim: 'tempo', factor: 60 }, hora: { dim: 'tempo', factor: 60 }, horas: { dim: 'tempo', factor: 60 },
  gota: { dim: 'gota', factor: 1 }, gotas: { dim: 'gota', factor: 1 }, gt: { dim: 'gota', factor: 1 },
  ui: { dim: 'UI', factor: 1 }, mEq: { dim: 'mEq', factor: 1 }, meq: { dim: 'mEq', factor: 1 },
  dia: { dim: 'tempo', factor: 1440 }, dias: { dim: 'tempo', factor: 1440 },
};
// "kg" de peso corporal: tratado como dimensão própria (mg/kg × kg = mg), sem conversão para mg.
const PATIENT: Record<string, { dim: string; factor: number }> = { kg: { dim: 'kgPV', factor: 1 } };

interface Unit { dim: Dim; factor: number }
export function parseUnit(raw: string): Unit | null {
  const s = raw.trim().replace(/\s+/g, '');
  if (!s) return { dim: {}, factor: 1 };
  const parts = s.split('/');
  const dim: Dim = {}; let factor = 1;
  for (const [i, p] of parts.entries()) {
    const key = p in BASE || p in PATIENT ? p : p.toLowerCase();
    const u = PATIENT[key] ?? BASE[key];
    if (!u) return null;
    const sign = i === 0 ? 1 : -1;
    dim[u.dim] = (dim[u.dim] ?? 0) + sign;
    factor *= sign === 1 ? u.factor : 1 / u.factor;
  }
  for (const k of Object.keys(dim)) if (dim[k] === 0) delete dim[k];
  return { dim, factor };
}
const mul = (a: Unit, b: Unit, sign: 1 | -1): Unit => {
  const dim: Dim = { ...a.dim };
  for (const [k, v] of Object.entries(b.dim)) dim[k] = (dim[k] ?? 0) + sign * v;
  for (const k of Object.keys(dim)) if (dim[k] === 0) delete dim[k];
  return { dim, factor: sign === 1 ? a.factor * b.factor : a.factor / b.factor };
};
const sameDim = (a: Dim, b: Dim) => { const ka = Object.keys(a).sort(), kb = Object.keys(b).sort(); return ka.length === kb.length && ka.every((k, i) => k === kb[i] && a[k] === b[k]); };

/** Número em português: 1.250,5 ou 2,5 ou 0.5. */
export function parseNumber(raw: string): number {
  const s = raw.trim();
  if (s.includes(',')) return Number(s.replace(/\./g, '').replace(',', '.'));
  if (/^\d{1,3}(\.\d{3})+$/.test(s)) return Number(s.replace(/\./g, ''));
  return Number(s);
}

const NUM = String.raw`\d+(?:[.,]\d+)*`;
const UNIT = String.raw`(?:[a-zA-Zµ]+(?:\s*\/\s*[a-zA-Zµ]+)*)?`;
const TERM = String.raw`(${NUM})\s*(${UNIT})`;
// Ex.: "10 mg/kg × 12 kg = 120 mg", "500 mL / 24 h = 20,8 mL/h", "3 x 4 = 12"
const CALC = new RegExp(String.raw`${TERM}\s*([×x*÷/])\s*${TERM}(?:\s*([×x*÷/])\s*${TERM})?\s*=\s*${TERM}`, 'g');

export interface CalcCheck { segment: string; expression: string; status: 'ok' | 'erro_conta' | 'erro_unidade' | 'nao_conferivel'; detail: string }

export function checkCalculations(text: string, segment: string): CalcCheck[] {
  const out: CalcCheck[] = [];
  for (const m of text.matchAll(CALC)) {
    const expression = m[0].trim();
    const terms = [[m[1], m[2]], [m[4], m[5]], ...(m[6] ? [[m[7], m[8]]] : [])] as [string, string][];
    const ops = [m[3], ...(m[6] ? [m[6]] : [])] as string[];
    const nums = terms.map(([n]) => parseNumber(n!));
    const result = parseNumber(m[9]!);
    let value = nums[0]!;
    ops.forEach((op, i) => { value = op === '÷' || op === '/' ? value / nums[i + 1]! : value * nums[i + 1]!; });
    // Unidade: só confere quando todas as unidades são conhecidas e ao menos uma foi escrita.
    const units = terms.map(([, u]) => parseUnit(u ?? ''));
    const resultUnit = parseUnit(m[10] ?? '');
    const anyUnit = terms.some(([, u]) => (u ?? '').trim()) || (m[10] ?? '').trim();
    let unitOk: boolean | null = null; let factor = 1;
    if (anyUnit && units.every(Boolean) && resultUnit) {
      let u = units[0]!;
      ops.forEach((op, i) => { u = mul(u, units[i + 1]!, op === '÷' || op === '/' ? -1 : 1); });
      unitOk = sameDim(u.dim, resultUnit.dim);
      factor = u.factor / resultUnit.factor;
    }
    const expected = value * factor;
    const close = Math.abs(expected - result) <= Math.max(0.011 * Math.abs(expected), 0.005);
    if (unitOk === false) out.push({ segment, expression, status: 'erro_unidade', detail: 'As unidades da conta não resultam na unidade escrita no resultado.' });
    else if (!close) out.push({ segment, expression, status: 'erro_conta', detail: `O resultado da conta é ${fmt(expected)}${(m[10] ?? '').trim() ? ` ${m[10]!.trim()}` : ''}, não ${m[9]}.` });
    else out.push({ segment, expression, status: unitOk === null && anyUnit ? 'nao_conferivel' : 'ok', detail: unitOk === null && anyUnit ? 'A conta bate; uma das unidades não é reconhecida pelo sistema, confira-a.' : 'Conta conferida.' });
  }
  return out;
}
const fmt = (n: number) => (Math.round(n * 100) / 100).toLocaleString('pt-BR');

// ---- Conferência do roteiro inteiro ---------------------------------------------------------
export interface ScriptChecks {
  pendingMarkers: number;
  markersBySegment: { segment: string; count: number }[];
  calculations: CalcCheck[];
  unknownSources: { segment: string; code: string }[];
  segmentsWithoutSource: number;
  words: number;
  estimatedMinutes: number;
  targetMinutes: number;
  durationOk: boolean;
  blocking: string[];          // o que impede a aprovação
}

export function checkScript(s: LessonScript, validSources: Set<string>, targetMinutes: number): ScriptChecks {
  const markersBySegment: ScriptChecks['markersBySegment'] = [];
  const calculations: CalcCheck[] = [];
  const unknownSources: ScriptChecks['unknownSources'] = [];
  let pending = 0; let withoutSource = 0;
  for (const { id, seg } of segments(s)) {
    const text = [seg.fala, seg.visual.texto_tela, seg.visual.descricao, seg.visual.formula].join('\n');
    const m = countPendingMarkers(text).total;
    if (m) { pending += m; markersBySegment.push({ segment: id, count: m }); }
    calculations.push(...checkCalculations([seg.fala, seg.visual.texto_tela, seg.visual.formula].join('\n'), id));
    for (const code of seg.fontes) if (!validSources.has(code)) unknownSources.push({ segment: id, code });
    if (!seg.fontes.length && seg.visual.tipo !== 'avatar') withoutSource++;
  }
  for (const [i, e] of s.exercicios.entries()) {
    const m = countPendingMarkers([e.pergunta, e.resposta, e.explicacao].join('\n')).total;
    if (m) { pending += m; markersBySegment.push({ segment: `exercicio${i + 1}`, count: m }); }
    calculations.push(...checkCalculations([e.pergunta, e.resposta, e.explicacao].join('\n'), `exercicio${i + 1}`));
  }
  const words = narrationWords(s);
  const estimatedMinutes = Math.round((words / WORDS_PER_MINUTE) * 10) / 10;
  const durationOk = estimatedMinutes >= targetMinutes * 0.75 && estimatedMinutes <= targetMinutes * 1.25;
  const blocking: string[] = [];
  if (pending) blocking.push(`${pending} marcação(ões) pendente(s) ([FONTE NECESSÁRIA], [CONFERIR DOSE] ou [INFORMAÇÃO NECESSÁRIA]).`);
  const wrong = calculations.filter((c) => c.status === 'erro_conta' || c.status === 'erro_unidade').length;
  if (wrong) blocking.push(`${wrong} conta(s) com resultado ou unidade errada.`);
  if (unknownSources.length) blocking.push(`${unknownSources.length} citação(ões) de fonte que não existe na pesquisa nem nas referências do professor.`);
  return { pendingMarkers: pending, markersBySegment, calculations, unknownSources, segmentsWithoutSource: withoutSource, words, estimatedMinutes, targetMinutes, durationOk, blocking };
}
