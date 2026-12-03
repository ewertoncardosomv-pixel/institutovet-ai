/**
 * Copia o site publicado (estático) seguindo só links do PRÓPRIO endereço.
 * Guarda cada arquivo com o caminho que ele teria na pasta enviada ao Cloudflare Pages
 * (/ → index.html, /cursos/ → cursos/index.html, /contato → contato.html).
 */
import { parse } from 'node-html-parser';
import type { FetchLike } from '../integrations/http.js';

export interface CrawledFile { path: string; contentType: string; content: Buffer }
export interface CrawlResult { files: CrawledFile[]; warnings: string[]; broken: { url: string; status: number | string; from: string[] }[] }

export interface CrawlLimits { maxFiles: number; maxBytes: number; timeoutMs: number; concurrency: number }
export const DEFAULT_LIMITS: CrawlLimits = { maxFiles: 400, maxBytes: 80 * 1024 * 1024, timeoutMs: 15_000, concurrency: 4 };

const HTML = /text\/html/i;
const CSS = /text\/css/i;

/** Caminho do arquivo dentro do site a partir da URL FINAL (depois de redirecionamentos). */
export function urlToPath(u: URL, contentType: string): string {
  let p = decodeURIComponent(u.pathname);
  if (p.endsWith('/')) p += 'index.html';
  else if (!/\.[a-z0-9]{1,8}$/i.test(p.split('/').pop() ?? '') && HTML.test(contentType)) p += '.html';
  return p.replace(/^\/+/, '');
}

/** Links/recursos referenciados num HTML (atributos que carregam arquivos do site). */
export function htmlRefs(html: string): string[] {
  const root = parse(html, { comment: false });
  const out: string[] = [];
  const add = (v: string | undefined) => { if (v && v.trim()) out.push(v.trim()); };
  root.querySelectorAll('a[href], link[href], area[href]').forEach((e) => add(e.getAttribute('href')));
  root.querySelectorAll('script[src], img[src], source[src], video[src], audio[src], track[src], embed[src], iframe[src]').forEach((e) => add(e.getAttribute('src')));
  root.querySelectorAll('video[poster]').forEach((e) => add(e.getAttribute('poster')));
  root.querySelectorAll('img[srcset], source[srcset]').forEach((e) => {
    for (const part of (e.getAttribute('srcset') ?? '').split(',')) add(part.trim().split(/\s+/)[0]);
  });
  root.querySelectorAll('meta[property="og:image"], meta[name="twitter:image"], meta[property="og:url"]').forEach((e) => add(e.getAttribute('content')));
  root.querySelectorAll('[style]').forEach((e) => out.push(...cssRefs(e.getAttribute('style') ?? '')));
  root.querySelectorAll('style').forEach((e) => out.push(...cssRefs(e.text)));
  return out;
}

/** url(...) e @import dentro de CSS. */
export function cssRefs(css: string): string[] {
  const out: string[] = [];
  for (const m of css.matchAll(/url\(\s*(['"]?)([^'")]+)\1\s*\)/gi)) out.push(m[2]!);
  for (const m of css.matchAll(/@import\s+(['"])([^'"]+)\1/gi)) out.push(m[2]!);
  return out;
}

function resolveSameOrigin(ref: string, base: URL, origin: string): URL | null {
  if (/^(mailto|tel|javascript|data|blob|whatsapp|sms):/i.test(ref) || ref.startsWith('#')) return null;
  try {
    const u = new URL(ref, base);
    if (u.origin !== origin) return null;
    u.hash = '';
    u.search = '';
    return u;
  } catch {
    return null;
  }
}

export async function crawlSite(startUrl: string, fetchFn: FetchLike = fetch, limits: CrawlLimits = DEFAULT_LIMITS): Promise<CrawlResult> {
  const start = new URL(startUrl);
  const origin = start.origin;
  const queue: URL[] = [new URL('/', origin), new URL('/robots.txt', origin), new URL('/sitemap.xml', origin)];
  const seen = new Set<string>(queue.map((u) => u.href));
  const referrers = new Map<string, Set<string>>();
  const files = new Map<string, CrawledFile>();
  const broken: CrawlResult['broken'] = [];
  const warnings: string[] = [];
  let bytes = 0;
  let stopped = false;
  const optional = new Set([new URL('/robots.txt', origin).href, new URL('/sitemap.xml', origin).href]);

  const enqueue = (ref: string, base: URL) => {
    const u = resolveSameOrigin(ref, base, origin);
    if (!u) return;
    if (!referrers.has(u.href)) referrers.set(u.href, new Set());
    referrers.get(u.href)!.add(base.pathname);
    if (seen.has(u.href)) return;
    seen.add(u.href);
    queue.push(u);
  };

  const fetchOne = async (u: URL) => {
    let res: Response;
    try {
      res = await fetchFn(u.href, { redirect: 'follow', signal: AbortSignal.timeout(limits.timeoutMs), headers: { 'User-Agent': 'INSTITUTOVET-AI-copia-do-site' } });
    } catch (err) {
      broken.push({ url: u.pathname, status: (err as Error).name === 'TimeoutError' ? 'tempo esgotado' : 'falha de conexão', from: [...(referrers.get(u.href) ?? [])] });
      return;
    }
    const finalUrl = new URL(res.url || u.href);
    if (!res.ok || finalUrl.origin !== origin) {
      if (!optional.has(u.href)) broken.push({ url: u.pathname, status: res.ok ? 'redireciona para fora do site' : res.status, from: [...(referrers.get(u.href) ?? [])] });
      await res.arrayBuffer().catch(() => undefined);
      return;
    }
    const contentType = res.headers.get('content-type') ?? '';
    const content = Buffer.from(await res.arrayBuffer());
    const path = urlToPath(finalUrl, contentType);
    if (files.has(path)) return; // mesmo arquivo alcançado por outro endereço (ex.: redirecionamento)
    if (files.size >= limits.maxFiles || bytes + content.length > limits.maxBytes) {
      if (!stopped) warnings.push(`A cópia parou no limite de ${limits.maxFiles} arquivos ou ${Math.round(limits.maxBytes / 1048576)} MB; o site pode ter mais arquivos.`);
      stopped = true;
      return;
    }
    bytes += content.length;
    files.set(path, { path, contentType, content });
    if (HTML.test(contentType)) htmlRefs(content.toString('utf8')).forEach((r) => enqueue(r, finalUrl));
    else if (CSS.test(contentType)) cssRefs(content.toString('utf8')).forEach((r) => enqueue(r, finalUrl));
    else if (path === 'sitemap.xml') for (const m of content.toString('utf8').matchAll(/<loc>\s*([^<\s]+)\s*<\/loc>/gi)) enqueue(m[1]!, finalUrl);
  };

  while (queue.length && !stopped) {
    const batch = queue.splice(0, limits.concurrency);
    await Promise.all(batch.map(fetchOne));
  }

  if (!files.has('index.html')) throw new Error(`Não foi possível abrir a página inicial de ${origin}.`);
  warnings.push('Arquivos que não são públicos (_redirects, _headers e funções do Cloudflare), se existirem no projeto, não entram na cópia: confira antes de publicar um pacote.');
  return { files: [...files.values()], warnings, broken };
}
