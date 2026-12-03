import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';

export interface SceneVisualInput {
  title: string;
  chapter: string;
  sequence: number;
  visualType: string;
  description: string;
  screenText: string;
  formula: string;
}

const SUP: Record<string, string> = { '0':'⁰','1':'¹','2':'²','3':'³','4':'⁴','5':'⁵','6':'⁶','7':'⁷','8':'⁸','9':'⁹','+':'⁺','-':'⁻','(':'⁽',')':'⁾','n':'ⁿ' };
const SUB: Record<string, string> = { '0':'₀','1':'₁','2':'₂','3':'₃','4':'₄','5':'₅','6':'₆','7':'₇','8':'₈','9':'₉','+':'₊','-':'₋','(':'₍',')':'₎' };
const SYMBOLS: Record<string, string> = {
  times: '×', cdot: '·', div: '÷', pm: '±', mp: '∓', approx: '≈', sim: '~', le: '≤', leq: '≤', ge: '≥', geq: '≥', neq: '≠', ne: '≠',
  to: '→', rightarrow: '→', leftarrow: '←', Rightarrow: '⇒', infty: '∞', degree: '°', circ: '°', propto: '∝', sum: 'Σ', partial: '∂',
  alpha: 'α', beta: 'β', gamma: 'γ', delta: 'δ', epsilon: 'ε', theta: 'θ', lambda: 'λ', mu: 'μ', pi: 'π', rho: 'ρ', sigma: 'σ', tau: 'τ', phi: 'φ', omega: 'ω',
  Delta: 'Δ', Sigma: 'Σ', Omega: 'Ω', Phi: 'Φ', Gamma: 'Γ', Lambda: 'Λ', Pi: 'Π', Theta: 'Θ', ldots: '…', dots: '…', cdots: '⋯', '%': '%',
};
const script = (text: string, map: Record<string, string>, mark: string) =>
  [...text].every((c) => map[c]) ? [...text].map((c) => map[c]).join('') : `${mark}(${text})`;

/**
 * Converte a fórmula em LaTeX do roteiro em texto legível para o slide (o slide é SVG puro,
 * sem motor de LaTeX). Cobre o que aparece em aula: frações, ×, ·, potências, índices,
 * raiz, letras gregas, \text{} e \mathrm{}. O que não reconhece fica sem a barra invertida.
 */
export function latexToText(latex: string): string {
  let t = latex.trim().replace(/^\$\$?|\$\$?$/g, '').replace(/^\\\[|\\\]$/g, '');
  t = t.replace(/\\(?:left|right|big|Big|bigg|Bigg)\s*([()[\]|.])/g, (_m, c: string) => (c === '.' ? '' : c));
  t = t.replace(/\\(?:text|mathrm|mathbf|mathit|operatorname|textbf|textit)\s*\{([^{}]*)\}/g, '$1');
  t = t.replace(/\^\s*(?:\{\s*\\circ\s*\}|\\circ)/g, '°');
  for (let i = 0; i < 10; i++) { // frações e raízes aninhadas: resolve de dentro para fora
    const before = t;
    t = t.replace(/\\[dt]?frac\s*\{([^{}]*)\}\s*\{([^{}]*)\}/g, (_m, a: string, b: string) => {
      const wrap = (x: string) => (/^[\p{L}\p{N}_.,%°]+$/u.test(x.trim()) ? x.trim() : `(${x.trim()})`);
      return `${wrap(a)}/${wrap(b)}`;
    });
    t = t.replace(/\\sqrt\s*\{([^{}]*)\}/g, '√($1)');
    if (t === before) break;
  }
  t = t.replace(/\^\{([^{}]*)\}/g, (_m, x: string) => script(x, SUP, '^')).replace(/\^([\w+\-])/g, (_m, x: string) => script(x, SUP, '^'));
  t = t.replace(/_\{([^{}]*)\}/g, (_m, x: string) => script(x, SUB, '_')).replace(/_([\w+\-])/g, (_m, x: string) => script(x, SUB, '_'));
  t = t.replace(/\\(%|[A-Za-z]+)/g, (_m, name: string) => SYMBOLS[name] ?? name);
  t = t.replace(/\\[,;:! ]|~/g, ' ').replace(/\\quad|\\qquad/g, ' ');
  t = t.replace(/[{}]/g, '').replace(/\s+/g, ' ').trim();
  return t;
}

function escapeXml(value: string): string {
  return value.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;').replaceAll("'", '&apos;');
}

function lines(value: string, maxChars = 54): string[] {
  const words = value.trim().split(/\s+/).filter(Boolean);
  const result: string[] = [];
  let line = '';
  for (const word of words) {
    if ((line ? `${line} ${word}` : word).length > maxChars && line) { result.push(line); line = word; }
    else line = line ? `${line} ${word}` : word;
  }
  if (line) result.push(line);
  return result.slice(0, 8);
}

/** Cria slide vetorial 16:9, sem texto/HTML fornecido pelo usuário ser interpretado como markup. */
const KIND_LABEL: Record<string, string> = { slide: 'SLIDE', imagem: 'IMAGEM', quadro: 'QUADRO', formula: 'FÓRMULA', esquema: 'ESQUEMA', avatar: 'PROFESSOR' };
const clip = (text: string, max: number) => (text.length > max ? `${text.slice(0, max - 1).trimEnd()}…` : text);

/**
 * Cria o slide vetorial 16:9. O texto de tela é o destaque; o tema da aula e o capítulo ficam
 * no cabeçalho. As posições são calculadas em sequência, então nada se sobrepõe.
 * Nenhum texto do roteiro é interpretado como marcação (tudo é escapado).
 */
export function renderSceneSvg(input: SceneVisualInput): string {
  const kind = escapeXml(KIND_LABEL[input.visualType] ?? input.visualType.toUpperCase());
  const main = input.screenText.trim() || input.description.trim() || input.chapter.trim();
  const mainLines = lines(main, 38).slice(0, 4);
  // A descrição do visual é instrução de produção ("conta no quadro"), não texto para o aluno: só vira destaque se não houver texto de tela.
  const notes: string[] = [];
  const formula = latexToText(input.formula);
  const formulaSize = formula.length > 70 ? 32 : formula.length > 50 ? 38 : 46;
  const formulaLines = lines(formula, Math.floor(1560 / (formulaSize * 0.55))).slice(0, 2);
  let y = 400;
  const mainSvg = mainLines.map((line, i) => `<text x="145" y="${y + i * 84}" class="main">${escapeXml(line)}</text>`).join('');
  y += (mainLines.length - 1) * 84 + 70;
  let formulaSvg = '';
  if (formulaLines.length) {
    const boxH = 70 + formulaLines.length * (formulaSize + 14);
    formulaSvg = `<rect x="145" y="${y}" width="1630" height="${boxH}" rx="18" class="formulaBox"/>` +
      formulaLines.map((line, i) => `<text x="185" y="${y + 50 + formulaSize * 0.8 + i * (formulaSize + 14)}" class="formula" style="font-size:${formulaSize}px">${escapeXml(line)}</text>`).join('');
    y += boxH + 40;
  }
  const notesY = Math.max(y + 30, 880);
  const notesSvg = notes.map((line, i) => `<text x="145" y="${Math.min(notesY, 940) + i * 34}" class="note">${escapeXml(line)}</text>`).join('');
  return `<?xml version="1.0" encoding="UTF-8"?>
<svg xmlns="http://www.w3.org/2000/svg" width="1920" height="1080" viewBox="0 0 1920 1080" role="img" aria-label="${escapeXml(main)}">
  <defs><linearGradient id="bg" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#071b35"/><stop offset="1" stop-color="#123d68"/></linearGradient></defs>
  <rect width="1920" height="1080" fill="url(#bg)"/><circle cx="1690" cy="170" r="360" fill="#ffffff" opacity=".035"/><circle cx="80" cy="1050" r="420" fill="#48a6d9" opacity=".07"/>
  <rect x="145" y="105" width="1630" height="8" rx="4" fill="#48a6d9"/>
  <text x="145" y="172" class="label">INSTITUTOVET  ·  ${kind}  ·  CENA ${input.sequence}</text>
  <text x="145" y="226" class="lesson">${escapeXml(clip(input.title, 90))}</text>
  <text x="145" y="272" class="chapter">${escapeXml(clip(input.chapter, 100))}</text>
  ${mainSvg}${formulaSvg}${notesSvg}
  <text x="145" y="1015" class="footer">AULA ILUSTRADA · MATERIAL DIDÁTICO</text><text x="1775" y="1015" text-anchor="end" class="footer">INSTITUTOVET</text>
  <style>.lesson{font:600 30px Arial,sans-serif;fill:#d6ecf8}.chapter{font:400 28px Arial,sans-serif;fill:#8fc7e6}.label{font:700 22px Arial,sans-serif;letter-spacing:4px;fill:#73c7ef}.main{font:700 66px Arial,sans-serif;fill:#fff}.note{font:400 26px Arial,sans-serif;fill:#c3d8e8}.formulaBox{fill:#ffffff;fill-opacity:.1;stroke:#8ed7fa;stroke-width:2}.formula{font-family:Arial,sans-serif;font-weight:600;fill:#fff}.footer{font:600 18px Arial,sans-serif;letter-spacing:3px;fill:#8daec8}</style>
</svg>`;
}

export async function saveSceneSvg(root: string, lessonId: string, sceneId: string, svg: string): Promise<string> {
  const dir = path.resolve(root, lessonId);
  await mkdir(dir, { recursive: true });
  const filename = `${sceneId}.svg`;
  const full = path.resolve(dir, filename);
  if (!full.startsWith(`${dir}${path.sep}`)) throw new Error('Caminho de visual inválido.');
  await writeFile(full, svg, 'utf8');
  return path.join(lessonId, filename);
}
