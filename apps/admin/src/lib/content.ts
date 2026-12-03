import { marked } from 'marked';
import DOMPurify from 'dompurify';

export type ContentType = 'article' | 'course_page' | 'ebook_page' | 'social_post' | 'other';
export type ContentStatus = 'draft' | 'in_review' | 'approved' | 'rejected' | 'published';

export interface ContentItem {
  id: string; type: ContentType; status: ContentStatus; title: string; slug: string; body: string; excerpt: string;
  seo_title: string; seo_description: string; focus_keyword: string; version: number;
  verification_notes: string;
  source_request_id: string | null; catalog_item_id?: string | null; approved_version: number | null; published_url: string | null;
  created_at: string; updated_at: string; approved_at: string | null; published_at: string | null; submitted_at: string | null;
  created_by_name?: string | null; updated_by_name?: string | null; submitted_by_name?: string | null;
  approved_by_name?: string | null; published_by_name?: string | null;
}

export const TYPE_LABEL: Record<ContentType, string> = {
  article: 'Artigo',
  course_page: 'Página de curso',
  ebook_page: 'Página de eBook',
  social_post: 'Post para rede social',
  other: 'Outro',
};

export const STATUS_INFO: Record<ContentStatus, { label: string; cls: string }> = {
  draft: { label: 'Rascunho', cls: 'neutral' },
  in_review: { label: '… Em revisão', cls: 'warn' },
  approved: { label: '✓ Aprovado', cls: 'good' },
  rejected: { label: '✕ Recusado', cls: 'bad' },
  published: { label: '● Publicado', cls: 'good' },
};

export const REVIEW_LABEL: Record<string, string> = {
  submit: 'Enviou para aprovação',
  approve: 'Aprovou',
  request_changes: 'Pediu ajustes',
  reject: 'Recusou',
  reopen: 'Reabriu como rascunho',
  publish: 'Marcou como publicado',
  invalidate: 'Editou depois de aprovado (aprovação anulada)',
};

/** Markdown → HTML seguro (DOMPurify remove scripts e atributos perigosos que uma IA possa ter escrito). */
export function renderMarkdown(md: string): string {
  return DOMPurify.sanitize(marked.parse(md, { async: false, gfm: true, breaks: false }) as string);
}

const norm = (s: string) => s.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().trim();
const slugify = (s: string) => norm(s).replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');

export interface SeoCheck { ok: boolean | 'warn'; label: string; detail?: string }

/** Verificações objetivas de SEO (não substituem revisão humana). */
export function seoChecks(item: Pick<ContentItem, 'type' | 'title' | 'slug' | 'body' | 'seo_title' | 'seo_description' | 'focus_keyword'>): SeoCheck[] {
  const checks: SeoCheck[] = [];
  const kw = norm(item.focus_keyword);
  const tl = item.seo_title.trim().length;
  const dl = item.seo_description.trim().length;
  const firstParagraph = norm(item.body.split(/\n\s*\n/).find((p) => p.trim() && !p.trim().startsWith('#')) ?? '');
  const words = item.body.replace(/[#*_>`-]/g, ' ').split(/\s+/).filter(Boolean).length;
  const isLong = item.type === 'article' || item.type === 'course_page' || item.type === 'ebook_page';

  checks.push(!tl ? { ok: false, label: 'Título SEO preenchido' }
    : tl > 60 ? { ok: 'warn', label: 'Título SEO com até 60 caracteres', detail: `${tl} caracteres: o Google pode cortar` }
      : tl < 30 ? { ok: 'warn', label: 'Título SEO com pelo menos 30 caracteres', detail: `${tl} caracteres` }
        : { ok: true, label: 'Título SEO com tamanho bom', detail: `${tl} caracteres` });
  checks.push(!dl ? { ok: false, label: 'Meta descrição preenchida' }
    : dl > 160 ? { ok: 'warn', label: 'Meta descrição com até 160 caracteres', detail: `${dl} caracteres: o Google pode cortar` }
      : dl < 120 ? { ok: 'warn', label: 'Meta descrição com pelo menos 120 caracteres', detail: `${dl} caracteres` }
        : { ok: true, label: 'Meta descrição com tamanho bom', detail: `${dl} caracteres` });
  if (!kw) {
    checks.push({ ok: false, label: 'Palavra-chave principal definida' });
  } else {
    checks.push({ ok: norm(item.seo_title).includes(kw), label: 'Palavra-chave no título SEO' });
    checks.push({ ok: norm(item.seo_description).includes(kw), label: 'Palavra-chave na meta descrição' });
    checks.push({ ok: firstParagraph.includes(kw) ? true : 'warn', label: 'Palavra-chave no primeiro parágrafo' });
    checks.push({ ok: item.slug.includes(slugify(item.focus_keyword)) ? true : 'warn', label: 'Palavra-chave no endereço (slug)' });
  }
  checks.push(item.slug.length > 75 ? { ok: 'warn', label: 'Endereço (slug) curto', detail: `${item.slug.length} caracteres` } : { ok: !!item.slug, label: 'Endereço (slug) definido' });
  if (isLong) {
    checks.push({ ok: words >= 300 ? true : 'warn', label: 'Texto com pelo menos 300 palavras', detail: `${words} palavras` });
    checks.push({ ok: /^\s{0,3}##\s/m.test(item.body) ? true : 'warn', label: 'Texto organizado com subtítulos (##)' });
  }
  return checks;
}

/** Arquivo Markdown com os campos de SEO no cabeçalho (front matter), pronto para sites estáticos. */
export function toMarkdownFile(item: ContentItem): string {
  const q = (s: string | number | null) => JSON.stringify(s ?? '');
  return [
    '---',
    `title: ${q(item.seo_title || item.title)}`,
    `heading: ${q(item.title)}`,
    `slug: ${q(item.slug)}`,
    `description: ${q(item.seo_description)}`,
    `keyword: ${q(item.focus_keyword)}`,
    `excerpt: ${q(item.excerpt)}`,
    `type: ${q(item.type)}`,
    `version: ${item.version}`,
    `approvedAt: ${q(item.approved_at)}`,
    `approvedBy: ${q(item.approved_by_name ?? '')}`,
    '---',
    '',
    item.body.trim(),
    '',
  ].join('\n');
}

export function downloadText(fileName: string, text: string, mime = 'text/markdown') {
  const url = URL.createObjectURL(new Blob([text], { type: `${mime};charset=utf-8` }));
  const a = document.createElement('a');
  a.href = url;
  a.download = fileName;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/** Marcações que impedem a aprovação até serem conferidas e removidas do texto. */
/** Mesmas marcações que o servidor confere (apps/api/src/lib/markers.ts). Bloqueiam a aprovação. */
const MARKERS = [
  { key: 'fonte', label: '[FONTE NECESSÁRIA]', re: /\[FONTE NECESSÁRIA\]/g },
  { key: 'dose', label: '[CONFERIR DOSE]', re: /\[CONFERIR DOSE\]/g },
  { key: 'info', label: '[INFORMAÇÃO NECESSÁRIA]', re: /\[INFORMAÇÃO NECESSÁRIA[^\]\n]{0,120}\]/g },
] as const;

export function pendingMarkers(body: string): { fonte: number; dose: number; info: number; total: number; text: string } {
  const counts = MARKERS.map((m) => ({ ...m, n: (body.match(m.re) ?? []).length }));
  const parts = counts.filter((c) => c.n > 0).map((c) => `${c.n} ${c.label}`);
  const text = parts.length <= 1 ? parts.join('') : `${parts.slice(0, -1).join(', ')} e ${parts.at(-1)}`;
  const [fonte, dose, info] = counts.map((c) => c.n) as [number, number, number];
  return { fonte, dose, info, total: fonte + dose + info, text };
}
