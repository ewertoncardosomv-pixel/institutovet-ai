import test from 'node:test';
import assert from 'node:assert/strict';
import { renderSceneSvg } from '../src/studio/visuals.js';

test('slide SVG é 16:9 e contém conteúdo escapado', () => {
  const svg = renderSceneSvg({ title: 'Aula <teste>', chapter: 'Capítulo & prática', sequence: 2,
    visualType: 'slide', description: 'Descrição científica', screenText: 'Cuidado <com> dose', formula: 'mg/kg × peso' });
  assert.match(svg, /width="1920" height="1080" viewBox="0 0 1920 1080"/);
  assert.match(svg, /Aula &lt;teste&gt;/);
  assert.match(svg, /Capítulo &amp; prática/);
  assert.match(svg, /Cuidado &lt;com&gt; dose/);
  assert.match(svg, /mg\/kg × peso/);
  assert.doesNotMatch(svg, /<script/i);
});

test('slide sem texto opcional permanece válido', () => {
  const svg = renderSceneSvg({ title: 'Tema', chapter: 'Introdução', sequence: 1,
    visualType: 'esquema', description: '', screenText: '', formula: '' });
  assert.match(svg, /<svg /);
  assert.match(svg, /INSTITUTOVET/);
});

test('fórmula em LaTeX vira texto legível no slide (sem barras e chaves)', async () => {
  const { latexToText, renderSceneSvg } = await import('../src/studio/visuals.js');
  assert.equal(latexToText('60\\,\\mathrm{mL/kg/dia} \\times 10\\,\\mathrm{kg} = 600\\,\\mathrm{mL/dia}'), '60 mL/kg/dia × 10 kg = 600 mL/dia');
  assert.equal(latexToText('\\frac{\\text{dose} \\times \\text{peso}}{\\text{concentração}}'), '(dose × peso)/concentração');
  assert.equal(latexToText('x^{2} + y_{1} \\geq \\sqrt{\\frac{a}{b}}'), 'x² + y₁ ≥ √(a/b)');
  assert.equal(latexToText('T = 38^\\circ C'), 'T = 38° C');
  const svg = renderSceneSvg({ title: 'Fluidoterapia de manutenção em cães e gatos: cálculo passo a passo para a rotina', chapter: 'Cálculo', sequence: 2,
    visualType: 'formula', description: '', screenText: 'Taxa diária', formula: '\\frac{a}{b}' });
  assert.ok(!svg.includes('\\frac'), 'LaTeX cru não pode aparecer no slide');
  assert.ok(svg.includes('Fluidoterapia de manutenção em cães e gatos'), 'tema da aula no cabeçalho');
});
