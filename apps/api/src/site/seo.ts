/**
 * Auditoria de SEO de uma versão do site (verificações objetivas, sem IA) e aplicação das
 * alterações aprovadas de título e meta descrição no HTML (o resto do arquivo fica intacto).
 */
import { parse } from 'node-html-parser';

export type Severity = 'erro' | 'aviso' | 'info';
export interface Issue { code: string; severity: Severity; message: string }
export interface PageAudit {
  path: string; url: string; title: string; description: string; h1: string[]; words: number;
  canonical: string; noindex: boolean; imagesWithoutAlt: number; issues: Issue[];
}
export interface SiteAudit { pages: PageAudit[]; siteIssues: Issue[]; counts: Record<Severity, number> }

export function pageUrl(path: string): string {
  if (path === 'index.html') return '/';
  if (path.endsWith('/index.html')) return `/${path.slice(0, -'index.html'.length)}`;
  return `/${path.replace(/\.html$/, '')}`;
}

/** Texto visível da página (sem scripts, estilos e menus de navegação), para contagem e para a IA. */
export function visibleText(html: string): string {
  const root = parse(html, { comment: false });
  root.querySelectorAll('script, style, noscript, template, svg').forEach((e) => e.remove());
  const body = root.querySelector('main') ?? root.querySelector('body') ?? root;
  return body.text.replace(/\s+/g, ' ').trim();
}

export function auditPage(path: string, html: string): PageAudit {
  const root = parse(html, { comment: false });
  const attr = (sel: string, a: string) => root.querySelector(sel)?.getAttribute(a)?.trim() ?? '';
  const title = root.querySelector('title')?.text.trim() ?? '';
  const description = attr('meta[name="description"]', 'content');
  const h1 = root.querySelectorAll('h1').map((e) => e.text.replace(/\s+/g, ' ').trim());
  const canonical = attr('link[rel="canonical"]', 'href');
  const robots = attr('meta[name="robots"]', 'content').toLowerCase();
  const noindex = robots.includes('noindex');
  const imgs = root.querySelectorAll('img');
  const imagesWithoutAlt = imgs.filter((i) => !i.hasAttribute('alt')).length;
  const words = visibleText(html).split(' ').filter((w) => /\p{L}/u.test(w)).length;
  const issues: Issue[] = [];
  const add = (code: string, severity: Severity, message: string) => issues.push({ code, severity, message });

  if (!title) add('title_missing', 'erro', 'Sem título (<title>).');
  else if (title.length > 60) add('title_long', 'aviso', `Título com ${title.length} caracteres (o Google costuma cortar depois de ~60).`);
  else if (title.length < 20) add('title_short', 'aviso', `Título curto (${title.length} caracteres).`);
  if (!description) add('description_missing', 'erro', 'Sem meta descrição.');
  else if (description.length > 160) add('description_long', 'aviso', `Meta descrição com ${description.length} caracteres (ideal até ~160).`);
  else if (description.length < 70) add('description_short', 'aviso', `Meta descrição curta (${description.length} caracteres).`);
  if (h1.length === 0) add('h1_missing', 'aviso', 'Sem título principal (H1).');
  else if (h1.length > 1) add('h1_multiple', 'info', `${h1.length} títulos principais (H1); o recomendado é um.`);
  if (!root.querySelector('html')?.getAttribute('lang')) add('lang_missing', 'aviso', 'Sem idioma declarado (<html lang="pt-BR">).');
  if (!root.querySelector('meta[name="viewport"]')) add('viewport_missing', 'erro', 'Sem meta viewport (página pode não se ajustar ao celular).');
  if (!canonical) add('canonical_missing', 'info', 'Sem endereço canônico (link rel="canonical").');
  if (!root.querySelector('meta[property="og:title"]') || !root.querySelector('meta[property="og:image"]')) add('og_missing', 'info', 'Faltam marcações de compartilhamento (og:title/og:image) para redes sociais.');
  if (imagesWithoutAlt) add('img_alt', 'aviso', `${imagesWithoutAlt} imagem(ns) sem texto alternativo (alt).`);
  if (noindex) add('noindex', 'erro', 'A página pede para NÃO ser indexada pelo Google (noindex).');
  if (words < 150) add('thin', 'info', `Pouco texto (${words} palavras).`);
  return { path, url: pageUrl(path), title, description, h1, words, canonical, noindex, imagesWithoutAlt, issues };
}

export function auditSite(pages: { path: string; html: string }[], has: (path: string) => boolean, broken: { url: string; status: number | string; from: string[] }[]): SiteAudit {
  const audits = pages.map((p) => auditPage(p.path, p.html));
  const dup = (key: 'title' | 'description', code: string, label: string) => {
    const groups = new Map<string, PageAudit[]>();
    for (const a of audits) if (a[key]) groups.set(a[key], [...(groups.get(a[key]) ?? []), a]);
    for (const [, list] of groups) if (list.length > 1) {
      for (const a of list) a.issues.push({ code, severity: 'aviso', message: `${label} repetido em ${list.length} páginas (${list.map((x) => x.url).join(', ')}).` });
    }
  };
  dup('title', 'title_duplicate', 'Título');
  dup('description', 'description_duplicate', 'Meta descrição');
  const siteIssues: Issue[] = [];
  // noindex na maioria das páginas é uma decisão do site inteiro (ex.: versão de teste), não um defeito de cada página:
  // vira um único alerta do site, para não esconder os problemas reais de cada página.
  const noindexed = audits.filter((a) => a.noindex);
  if (audits.length >= 5 && noindexed.length / audits.length >= 0.8) {
    for (const a of noindexed) a.issues = a.issues.filter((i) => i.code !== 'noindex');
    siteIssues.push({ code: 'noindex_site', severity: 'erro', message: `${noindexed.length} de ${audits.length} páginas pedem para NÃO ser indexadas pelo Google (noindex). Isso é esperado numa versão de teste, mas precisa ser retirado antes de o site ir para o domínio oficial; senão ele some do Google.` });
  }
  if (!has('robots.txt')) siteIssues.push({ code: 'robots_missing', severity: 'aviso', message: 'O site não tem robots.txt.' });
  if (!has('sitemap.xml')) siteIssues.push({ code: 'sitemap_missing', severity: 'aviso', message: 'O site não tem sitemap.xml (mapa do site para o Google).' });
  for (const b of broken) siteIssues.push({ code: 'broken_link', severity: 'erro', message: `Link quebrado: ${b.url} (${b.status})${b.from.length ? ` — aparece em ${b.from.slice(0, 3).join(', ')}` : ''}.` });
  const counts: Record<Severity, number> = { erro: 0, aviso: 0, info: 0 };
  for (const i of [...siteIssues, ...audits.flatMap((a) => a.issues)]) counts[i.severity]++;
  audits.sort((a, b) => a.url.localeCompare(b.url));
  return { pages: audits, siteIssues, counts };
}

const escAttr = (s: string) => s.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const escText = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

/** Troca (ou insere) o <title> e a meta descrição; não mexe em mais nada do arquivo. */
export function applyMetaChanges(html: string, changes: { title?: string; description?: string }): string {
  let out = html;
  const insertInHead = (tag: string) => {
    if (/<\/head>/i.test(out)) out = out.replace(/<\/head>/i, `  ${tag}\n</head>`);
    else throw new Error('Página sem <head>: não foi possível inserir a marcação.');
  };
  if (changes.title !== undefined) {
    const tag = `<title>${escText(changes.title)}</title>`;
    if (/<title\b[^>]*>[\s\S]*?<\/title>/i.test(out)) out = out.replace(/<title\b[^>]*>[\s\S]*?<\/title>/i, tag);
    else insertInHead(tag);
  }
  if (changes.description !== undefined) {
    const re = /<meta\b(?=[^>]*\bname\s*=\s*["']description["'])[^>]*>/i;
    const tag = `<meta name="description" content="${escAttr(changes.description)}">`;
    if (re.test(out)) out = out.replace(re, tag);
    else insertInHead(tag);
  }
  return out;
}

export const SEO_SYSTEM = [
  'Você é especialista em SEO para o site do InstitutoVet (educação em medicina veterinária: cursos, livros e artigos). Escreva em português do Brasil.',
  'Proponha um TÍTULO (até 60 caracteres) e uma META DESCRIÇÃO (entre 120 e 155 caracteres) para a página, a partir SOMENTE do conteúdo dela.',
  'REGRAS: não invente informações que não estejam na página (preços, datas, números, certificações, promessas); não use letras maiúsculas em excesso nem emojis; inclua o termo principal da página de forma natural; o título pode terminar com " | InstitutoVet" se couber.',
  'Responda APENAS com JSON: {"title": "...", "description": "...", "reason": "uma frase explicando a escolha"}',
].join('\n');

export function seoPrompt(page: PageAudit, text: string): string {
  return [
    `Endereço: ${page.url}`,
    `Título atual: ${page.title || '(nenhum)'}`,
    `Meta descrição atual: ${page.description || '(nenhuma)'}`,
    `Títulos principais (H1): ${page.h1.join(' | ') || '(nenhum)'}`,
    'Texto da página (início):',
    text.slice(0, 5000),
  ].join('\n');
}
