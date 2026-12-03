/**
 * Testes do módulo de site (Etapa 11): cópia do site, auditoria de SEO, alterações com aprovação e pacote ZIP.
 * O site é simulado (nenhum acesso real à internet).
 */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { FastifyInstance } from 'fastify';
import { loadConfig } from '../src/config.js';
import { createDb, type Db } from '../src/lib/db.js';
import { runMigrations } from '../src/lib/migrator.js';
import { buildServer } from '../src/server.js';
import { Orchestrator } from '../src/ai/orchestrator.js';
import { hashPassword } from '../src/lib/passwords.js';
import type { AIProvider, GenerateInput } from '../src/ai/types.js';
import { crawlSite, cssRefs, htmlRefs, urlToPath } from '../src/site/crawl.js';
import { applyMetaChanges, auditPage, auditSite, pageUrl } from '../src/site/seo.js';
import { buildZip, crc32 } from '../src/site/zip.js';

const DATABASE_URL = process.env.TEST_DATABASE_URL;
if (!DATABASE_URL) throw new Error('Defina TEST_DATABASE_URL para rodar os testes.');

const ORIGIN = 'https://site.example';
const page = (title: string, body: string, extra = '') =>
  `<!doctype html><html lang="pt-BR"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>${title}</title>${extra}</head><body>${body}</body></html>`;

const SITE: Record<string, { status?: number; type?: string; body: string; redirect?: string }> = {
  '/': { type: 'text/html; charset=utf-8', body: page('InstitutoVet — cursos e livros de medicina veterinária', `
    <h1>InstitutoVet</h1><link rel="stylesheet" href="/css/s.css">
    <a href="/cursos/">Cursos</a> <a href="/contato">Contato</a> <a href="/velho">Antigo</a>
    <a href="https://fora.example/x">Fora</a> <a href="mailto:a@b.c">E-mail</a> <a href="#topo">Topo</a>
    <img src="/img/logo.png" alt="Logo"> <img srcset="/img/b.png 1x, /img/b2.png 2x"> <img src="/img/logo.png?v=2" alt="x">`,
  '<meta name="description" content="Cursos presenciais e online, livros e artigos de medicina veterinária para médicos-veterinários e estudantes.">') },
  '/css/s.css': { type: 'text/css', body: 'body{background:url("../img/fundo.jpg")} @import "/css/b.css";' },
  '/css/b.css': { type: 'text/css', body: 'h1{color:red}' },
  '/img/logo.png': { type: 'image/png', body: 'PNG1' },
  '/img/b.png': { type: 'image/png', body: 'PNG2' },
  '/img/b2.png': { type: 'image/png', body: 'PNG3' },
  '/img/fundo.jpg': { type: 'image/jpeg', body: 'JPG' },
  '/cursos/': { type: 'text/html', body: page('Cursos', '<h1>Cursos</h1><h1>Outro</h1><p>Lista</p>', '<meta name="robots" content="noindex">') },
  '/contato': { redirect: '/contato/', body: '' },
  '/contato/': { type: 'text/html', body: page('Cursos', '<h1>Contato</h1>') },
  '/oculta/': { type: 'text/html', body: page('Página só no sitemap', '<h1>Oculta</h1>', '<meta name="description" content="x">') },
  '/sitemap.xml': { type: 'application/xml', body: `<urlset><url><loc>${ORIGIN}/</loc></url><url><loc>${ORIGIN}/oculta/</loc></url></urlset>` },
};

function siteFetch() {
  const calls: string[] = [];
  const fn = (async (input: string | URL | Request) => {
    const u = new URL(String(input));
    calls.push(u.pathname + u.search);
    let entry = SITE[u.pathname];
    let finalPath = u.pathname;
    if (entry?.redirect) { finalPath = entry.redirect; entry = SITE[finalPath]; }
    const res = entry
      ? new Response(entry.body, { status: entry.status ?? 200, headers: { 'content-type': entry.type ?? 'text/plain' } })
      : new Response('não encontrado', { status: 404, headers: { 'content-type': 'text/html' } });
    Object.defineProperty(res, 'url', { value: ORIGIN + finalPath });
    return res;
  }) as typeof fetch;
  return { fn, calls };
}

// ---------------------------------------------------------------- unidades

test('urlToPath segue o formato de pastas do Cloudflare Pages', () => {
  assert.equal(urlToPath(new URL(`${ORIGIN}/`), 'text/html'), 'index.html');
  assert.equal(urlToPath(new URL(`${ORIGIN}/cursos/`), 'text/html'), 'cursos/index.html');
  assert.equal(urlToPath(new URL(`${ORIGIN}/contato`), 'text/html'), 'contato.html');
  assert.equal(urlToPath(new URL(`${ORIGIN}/css/s.css`), 'text/css'), 'css/s.css');
  assert.equal(urlToPath(new URL(`${ORIGIN}/livros/neuro%20coluna.pdf`), 'application/pdf'), 'livros/neuro coluna.pdf');
  assert.equal(pageUrl('cursos/index.html'), '/cursos/');
  assert.equal(pageUrl('contato.html'), '/contato');
  assert.equal(pageUrl('index.html'), '/');
});

test('htmlRefs e cssRefs encontram os arquivos usados pela página', () => {
  const refs = htmlRefs('<a href="/a"></a><img srcset="/x.png 1x, /y.png 2x"><div style="background:url(/z.jpg)"></div><meta property="og:image" content="/og.png"><style>p{background:url(\'/w.png\')}</style>');
  assert.deepEqual(refs.sort(), ['/a', '/og.png', '/w.png', '/x.png', '/y.png', '/z.jpg']);
  assert.deepEqual(cssRefs('a{b:url( "f.png" )} @import \'g.css\';'), ['f.png', 'g.css']);
});

test('crawl: copia só o próprio site, segue CSS, srcset, sitemap e redirecionamento; lista links quebrados', async () => {
  const { fn, calls } = siteFetch();
  const r = await crawlSite(`${ORIGIN}/`, fn);
  const paths = r.files.map((f) => f.path).sort();
  assert.deepEqual(paths, ['contato/index.html', 'css/b.css', 'css/s.css', 'cursos/index.html', 'img/b.png', 'img/b2.png', 'img/fundo.jpg', 'img/logo.png', 'index.html', 'oculta/index.html', 'sitemap.xml']);
  assert.ok(!calls.some((c) => c.includes('fora')), 'não acessa outros sites');
  assert.equal(calls.filter((c) => c === '/img/logo.png').length, 1, 'ignora ?v=2 (mesmo arquivo)');
  assert.deepEqual(r.broken, [{ url: '/velho', status: 404, from: ['/'] }]);
  assert.ok(!paths.includes('robots.txt'), 'robots.txt ausente fica de fora (a auditoria aponta)');
  assert.ok(r.warnings.some((w) => /_redirects/.test(w)));
});

test('crawl: limite de arquivos interrompe com aviso; página inicial fora do ar é erro', async () => {
  const r = await crawlSite(`${ORIGIN}/`, siteFetch().fn, { maxFiles: 3, maxBytes: 10_000_000, timeoutMs: 5000, concurrency: 2 });
  assert.equal(r.files.length, 3);
  assert.ok(r.warnings.some((w) => /limite de 3 arquivos/.test(w)));
  const down = (async () => new Response('x', { status: 500 })) as unknown as typeof fetch;
  await assert.rejects(crawlSite(`${ORIGIN}/`, down), /página inicial/);
});

test('auditoria: aponta título/descrição ausentes, duplicados, noindex, H1, alt e links quebrados', () => {
  const pages = [
    { path: 'index.html', html: SITE['/']!.body },
    { path: 'cursos/index.html', html: SITE['/cursos/']!.body },
    { path: 'contato/index.html', html: SITE['/contato/']!.body },
  ];
  const a = auditSite(pages, (p) => p !== 'robots.txt', [{ url: '/velho', status: 404, from: ['/'] }]);
  const codes = (url: string) => a.pages.find((p) => p.url === url)!.issues.map((i) => i.code);
  assert.ok(codes('/').includes('img_alt'));
  assert.ok(!codes('/').includes('description_missing'));
  assert.ok(codes('/cursos/').includes('noindex'));
  assert.ok(codes('/cursos/').includes('h1_multiple'));
  assert.ok(codes('/cursos/').includes('title_duplicate'), 'título "Cursos" repetido em /cursos/ e /contato/');
  assert.ok(codes('/contato/').includes('description_missing'));
  assert.deepEqual(a.siteIssues.map((i) => i.code), ['robots_missing', 'broken_link']);
  assert.ok(a.counts.erro >= 3);
  const bare = auditPage('x.html', '<html><head><title>T</title></head><body></body></html>');
  assert.ok(['lang_missing', 'viewport_missing', 'h1_missing', 'title_short'].every((c) => bare.issues.some((i) => i.code === c)));
});

test('applyMetaChanges troca ou insere título e descrição sem mexer no resto', () => {
  const html = '<html><head><meta content="velha" name="description"><title>Antigo</title><script>var x="<title>";</script></head><body>oi</body></html>';
  const out = applyMetaChanges(html, { title: 'Novo & "melhor" <título>', description: 'Desc "nova"' });
  assert.match(out, /<title>Novo &amp; "melhor" &lt;título&gt;<\/title>/);
  assert.match(out, /<meta name="description" content="Desc &quot;nova&quot;">/);
  assert.match(out, /var x="<title>";/, 'script intacto');
  assert.match(out, /<body>oi<\/body>/);
  const inserted = applyMetaChanges('<html><head></head><body></body></html>', { title: 'T', description: 'D' });
  assert.match(inserted, /<title>T<\/title>\n<\/head>|<title>T<\/title>[\s\S]*<\/head>/);
  assert.match(inserted, /<meta name="description" content="D">/);
  assert.throws(() => applyMetaChanges('<p>sem head</p>', { title: 'x' }), /sem <head>/);
});

test('ZIP: estrutura válida (conferida pelo unzip do sistema), nomes com acento', () => {
  assert.equal(crc32(Buffer.from('123456789')), 0xcbf43926);
  const zip = buildZip([{ path: 'index.html', content: Buffer.from('<h1>Olá</h1>') }, { path: 'cursos/neuro ação.html', content: Buffer.from('x') }]);
  const dir = mkdtempSync(join(tmpdir(), 'zip-'));
  const file = join(dir, 'a.zip');
  writeFileSync(file, zip);
  const out = execFileSync('unzip', ['-t', file], { encoding: 'utf8' });
  assert.match(out, /No errors detected/);
  assert.match(execFileSync('unzip', ['-l', file], { encoding: 'utf8' }), /cursos\/neuro ação\.html/);
});

// ---------------------------------------------------------------- rotas

class Stub implements AIProvider {
  readonly id = 'anthropic'; readonly label = 'Claude'; readonly vendor = 'T'; readonly defaultModel = 'm';
  calls: GenerateInput[] = [];
  reply = JSON.stringify({ title: 'Contato | InstitutoVet', description: 'Fale com o InstitutoVet: dúvidas sobre cursos, livros e artigos de medicina veterinária para médicos-veterinários.', reason: 'Título único e descritivo.' });
  isConfigured() { return true; }
  async generate(input: GenerateInput) { this.calls.push(input); return { text: this.reply, model: 'm', inputTokens: 1, outputTokens: 1 }; }
  async listModels() { return []; }
}
const ai = new Stub();
let db: Db;
let app: FastifyInstance;
const cookies: Record<string, string> = {};
const call = (who: string, method: string, url: string, payload?: unknown) =>
  app.inject({ method: method as 'GET', url: `/api/site${url}`, headers: { cookie: cookies[who]! }, payload: payload as object });

before(async () => {
  db = createDb(DATABASE_URL);
  await db.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public;');
  await runMigrations(db, () => {});
  const config = loadConfig({ NODE_ENV: 'test', DATABASE_URL, JWT_SECRET: 's'.repeat(40), SITE_URL: `${ORIGIN}/` } as NodeJS.ProcessEnv);
  const providers = new Map<string, AIProvider>([[ai.id, ai]]);
  app = await buildServer({ config, db, providers, orchestrator: new Orchestrator(db, providers), fetchFn: siteFetch().fn });
  const hash = await hashPassword('senha-teste-123');
  for (const [name, superadmin, perms] of [
    ['admin', true, []], ['editor', false, ['site.manage', 'ai.use']], ['aprovador', false, ['site.approve', 'site.manage']], ['leitor', false, []],
  ] as [string, boolean, string[]][]) {
    const { rows } = await db.query<{ id: string }>(`INSERT INTO users (name, email, password_hash, is_superadmin) VALUES ($1, $2, $3, $4) RETURNING id`, [name, `${name}@t.local`, hash, superadmin]);
    for (const p of perms) await db.query('INSERT INTO user_permissions VALUES ($1, $2)', [rows[0]!.id, p]);
    const login = await app.inject({ method: 'POST', url: '/api/auth/login', payload: { email: `${name}@t.local`, password: 'senha-teste-123' } });
    cookies[name] = `ivai_session=${login.cookies.find((c) => c.name === 'ivai_session')!.value}`;
  }
});

after(async () => {
  await app?.close();
  await db?.end();
});

let snapId = '';

test('rotas: copiar o site cria a versão com arquivos e auditoria; exige permissão', async () => {
  assert.equal((await call('leitor', 'POST', '/snapshots')).statusCode, 403);
  const res = await call('editor', 'POST', '/snapshots');
  assert.equal(res.statusCode, 201, res.body);
  snapId = res.json().snapshot.id;
  assert.equal(res.json().snapshot.files, 11);
  const detail = (await call('editor', 'GET', `/snapshots/${snapId}`)).json();
  assert.equal(detail.files.length, 11);
  assert.ok(detail.audit.pages.some((p: { url: string }) => p.url === '/contato/'));
  assert.ok(detail.audit.siteIssues.some((i: { code: string }) => i.code === 'broken_link'));
  const list = (await call('editor', 'GET', '/')).json();
  assert.equal(list.siteUrl, `${ORIGIN}/`);
  assert.equal(list.snapshots.length, 1);
});

test('rotas: código do arquivo vem como texto puro (nunca executa no painel)', async () => {
  const r = await call('editor', 'GET', `/snapshots/${snapId}/source?path=${encodeURIComponent('index.html')}`);
  assert.equal(r.statusCode, 200);
  assert.match(r.headers['content-type'] as string, /^text\/plain/);
  assert.equal(r.headers['x-content-type-options'], 'nosniff');
  assert.match(r.body, /<h1>InstitutoVet<\/h1>/);
});

test('rotas: IA sugere; quem propôs não aprova; outro aprova; nova versão aplica só o aprovado', async () => {
  const sug = await call('editor', 'POST', `/snapshots/${snapId}/suggest`, { paths: ['contato/index.html', 'nao/existe.html'], provider: 'anthropic' });
  assert.equal(sug.statusCode, 200, sug.body);
  assert.deepEqual(sug.json().results.map((r: { ok: boolean }) => r.ok), [true, false]);
  assert.match(ai.calls[0]!.prompt, /Endereço: \/contato\//);
  assert.match(ai.calls[0]!.system!, /não invente informações/);
  let changes = (await call('editor', 'GET', `/snapshots/${snapId}`)).json().changes;
  assert.equal(changes.length, 2);
  const title = changes.find((c: { field: string }) => c.field === 'title');
  const desc = changes.find((c: { field: string }) => c.field === 'description');
  assert.equal(title.before_value, 'Cursos');

  // Proposta repetida substitui a anterior.
  await call('editor', 'POST', `/snapshots/${snapId}/suggest`, { paths: ['contato/index.html'], provider: 'anthropic' });
  changes = (await call('editor', 'GET', `/snapshots/${snapId}`)).json().changes;
  assert.equal(changes.filter((c: { status: string }) => c.status === 'proposed').length, 2);
  assert.equal(changes.filter((c: { status: string }) => c.status === 'rejected').length, 2);
  const live = changes.filter((c: { status: string }) => c.status === 'proposed');
  const liveTitle = live.find((c: { field: string }) => c.field === 'title');
  const liveDesc = live.find((c: { field: string }) => c.field === 'description');
  assert.notEqual(liveTitle.id, title.id);
  void desc;

  assert.equal((await call('editor', 'POST', `/changes/${liveTitle.id}/review`, { action: 'approve' })).statusCode, 403, 'sem permissão de aprovar');
  // Proposta manual do aprovador não pode ser aprovada por ele mesmo.
  const manual = await call('aprovador', 'POST', '/changes', { snapshot_id: snapId, path: 'index.html', field: 'title', value: 'Início | InstitutoVet' });
  assert.equal(manual.statusCode, 201);
  assert.equal((await call('aprovador', 'POST', `/changes/${manual.json().id}/review`, { action: 'approve' })).statusCode, 403);
  assert.equal((await call('aprovador', 'POST', `/changes/${liveDesc.id}/review`, { action: 'reject' })).statusCode, 400, 'recusa exige motivo');
  assert.equal((await call('aprovador', 'POST', `/changes/${liveDesc.id}/review`, { action: 'reject', note: 'Prefiro a atual' })).statusCode, 200);
  assert.equal((await call('aprovador', 'POST', `/changes/${liveTitle.id}/review`, { action: 'approve' })).statusCode, 200);
  assert.equal((await call('aprovador', 'POST', `/changes/${liveTitle.id}/review`, { action: 'approve' })).statusCode, 409);

  const applied = await call('aprovador', 'POST', `/snapshots/${snapId}/apply`);
  assert.equal(applied.statusCode, 201, applied.body);
  const newId = applied.json().snapshot.id;
  assert.equal(applied.json().snapshot.kind, 'edit');
  assert.equal(applied.json().snapshot.parent_id, snapId);
  const newHtml = (await call('editor', 'GET', `/snapshots/${newId}/source?path=${encodeURIComponent('contato/index.html')}`)).body;
  assert.match(newHtml, /<title>Contato \| InstitutoVet<\/title>/);
  assert.doesNotMatch(newHtml, /Fale com o InstitutoVet/, 'descrição recusada não entra');
  const oldHtml = (await call('editor', 'GET', `/snapshots/${snapId}/source?path=${encodeURIComponent('contato/index.html')}`)).body;
  assert.match(oldHtml, /<title>Cursos<\/title>/, 'versão de origem fica intacta');
  // Arquivos não alterados reaproveitam o mesmo conteúdo (sem duplicar no banco).
  const blobs = (await db.query('SELECT count(*)::int AS n FROM site_blobs')).rows[0].n;
  assert.equal(blobs, 12);
  assert.equal((await call('aprovador', 'POST', `/snapshots/${snapId}/apply`)).statusCode, 400, 'nada mais aprovado');
  const status = (await db.query(`SELECT status, applied_snapshot_id FROM site_changes WHERE id = $1`, [liveTitle.id])).rows[0];
  assert.deepEqual([status.status, status.applied_snapshot_id], ['applied', newId]);

  const zipRes = await call('editor', 'GET', `/snapshots/${newId}/export`);
  assert.equal(zipRes.statusCode, 200);
  assert.equal(zipRes.headers['content-type'], 'application/zip');
  const dir = mkdtempSync(join(tmpdir(), 'site-'));
  writeFileSync(join(dir, 's.zip'), zipRes.rawPayload);
  assert.match(execFileSync('unzip', ['-t', join(dir, 's.zip')], { encoding: 'utf8' }), /No errors detected/);
  assert.match(execFileSync('unzip', ['-p', join(dir, 's.zip'), 'contato/index.html'], { encoding: 'utf8' }), /Contato \| InstitutoVet/);
  const actions = (await db.query(`SELECT action FROM audit_logs WHERE action LIKE 'site.%' ORDER BY id`)).rows.map((r) => r.action);
  assert.deepEqual(actions, ['site.snapshot_created', 'site.seo_suggested', 'site.seo_suggested', 'site.change_proposed', 'site.change_rejected', 'site.change_approved', 'site.snapshot_created', 'site.exported']);
});

test('rotas: IA com título longo demais é descartada, sem criar proposta', async () => {
  ai.reply = JSON.stringify({ title: 'x'.repeat(90), description: 'curta', reason: 'r' });
  const r = (await call('editor', 'POST', `/snapshots/${snapId}/suggest`, { paths: ['oculta/index.html'], provider: 'anthropic' })).json();
  assert.equal(r.results[0].ok, false);
  assert.match(r.results[0].message, /título descartado \(90 caracteres/);
});

test('noindex na maioria das páginas vira um único alerta do site', () => {
  const page = (t: string) => `<html lang="pt-BR"><head><title>${t} — título de exemplo</title><meta name="robots" content="noindex"></head><body><h1>${t}</h1></body></html>`;
  const pages = ['a', 'b', 'c', 'd', 'e'].map((x) => ({ path: `${x}/index.html`, html: page(`Página ${x}`) }));
  const r = auditSite(pages, () => true, []);
  assert.equal(r.siteIssues.filter((i) => i.code === 'noindex_site').length, 1);
  assert.ok(r.pages.every((p) => !p.issues.some((i) => i.code === 'noindex')));
  const one = auditSite(pages.slice(0, 1), () => true, []);
  assert.ok(one.pages[0]!.issues.some((i) => i.code === 'noindex'), 'site pequeno mantém o alerta por página');
});
