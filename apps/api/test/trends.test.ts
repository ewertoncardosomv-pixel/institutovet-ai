/**
 * Testes do módulo de Tendências (pesquisa com busca na internet) contra PostgreSQL real.
 * - Conectores: o formato de resposta de cada API oficial é simulado e conferido.
 * - Fluxo: IAs dublês pesquisam e consolidam; o sistema valida as fontes.
 */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import type { FastifyInstance } from 'fastify';
import { loadConfig } from '../src/config.js';
import { createDb, type Db } from '../src/lib/db.js';
import { runMigrations } from '../src/lib/migrator.js';
import { buildServer } from '../src/server.js';
import { Orchestrator } from '../src/ai/orchestrator.js';
import { ResearchRunner } from '../src/ai/research.js';
import { hashPassword } from '../src/lib/passwords.js';
import { applyCitations, describeProviderError, type AIProvider, type GenerateInput, type ResearchInput, type WebSource } from '../src/ai/types.js';
import { OpenAIProvider } from '../src/ai/providers/openai.js';
import { GeminiProvider, resolveGoogleRedirect } from '../src/ai/providers/gemini.js';
import { AnthropicProvider } from '../src/ai/providers/anthropic.js';
import { indexSources, parseReport } from '../src/trends/research.js';

const DATABASE_URL = process.env.TEST_DATABASE_URL;
if (!DATABASE_URL) throw new Error('Defina TEST_DATABASE_URL para rodar os testes.');

// ---------------------------------------------------------------- funções puras

test('applyCitations numera fontes na ordem do texto e junta URLs repetidas', () => {
  const text = 'Primeira frase. Segunda frase.';
  const a = { url: 'https://a.org/x?utm_source=y', title: 'A' };
  const b = { url: 'https://b.org/', title: '' };
  const r = applyCitations(text, [
    { end: 30, source: b },
    { end: 15, source: a },
    { end: 30, source: { url: 'https://a.org/x', title: 'A de novo' } },
  ]);
  assert.equal(r.text, 'Primeira frase. [1] Segunda frase. [1][2]');
  assert.deepEqual(r.sources, [{ url: 'https://a.org/x', title: 'A' }, { url: 'https://b.org/', title: 'b.org' }], 'utm_* removido do link');
  assert.equal(applyCitations('t', [{ end: 1, source: { url: 'https://c.org/p?id=7&utm_source=openai', title: 'C' } }]).sources[0]!.url, 'https://c.org/p?id=7');
});

test('indexSources cria códigos globais e registra quais IAs acharam cada página', () => {
  const { sources, texts } = indexSources([
    { provider: 'openai', text: 'X [1] Y [2] Z [9]', sources: [{ url: 'https://p.org/1', title: 'P1' }, { url: 'https://p.org/2', title: 'P2' }] },
    { provider: 'gemini', text: 'W [1]', sources: [{ url: 'https://p.org/2/', title: 'P2' }] },
  ]);
  assert.deepEqual(sources.map((s) => [s.id, s.providers]), [['S1', ['openai']], ['S2', ['openai', 'gemini']]]);
  assert.equal(texts[0]!.text, 'X [S1] Y [S2] Z [9]');
  assert.equal(texts[1]!.text, 'W [S2]');
});

test('parseReport descarta fontes inventadas e tendências sem fonte', () => {
  const { sources } = indexSources([{ provider: 'openai', text: '', sources: [{ url: 'https://p.org/1', title: 'P1' }] }]);
  const raw = 'Segue:\n```json\n' + JSON.stringify({
    resumo: 'R',
    tendencias: [
      { titulo: 'Boa', evidencia: 'Sinal de mercado', fontes: ['s1', 'S7'], ideias: { artigo: 'A' } },
      { titulo: 'Sem fonte', fontes: ['S99'] },
    ],
    lacunas: ['L'],
  }) + '\n```';
  const r = parseReport(raw, sources, ['aviso prévio']);
  assert.equal(r.tendencias.length, 1);
  assert.equal(r.tendencias[0]!.evidencia, 'sinal_de_mercado');
  assert.deepEqual(r.tendencias[0]!.fontes.map((f) => f.id), ['S1']);
  assert.deepEqual(r.tendencias[0]!.encontrada_por, ['openai']);
  assert.equal(r.tendencias[0]!.relevancia_brasil, 'não avaliado');
  assert.ok(r.avisos.includes('aviso prévio'));
  assert.ok(r.avisos.some((a) => a.includes('"Sem fonte"')));
  assert.ok(r.avisos.some((a) => a.includes('2 referência(s)')));
  assert.throws(() => parseReport('sem json', sources, []), /formato esperado/);
  // Códigos S que escapam para o texto viram o site da fonte.
  const h = parseReport(JSON.stringify({ resumo: 'Ver S1.', tendencias: [{ titulo: 'T', descricao: 'Segundo S1, algo.', fontes: ['S1'] }], lacunas: ['S1 é antiga'] }), sources, []);
  assert.equal(h.resumo, 'Ver a fonte de p.org.');
  assert.equal(h.tendencias[0]!.descricao, 'Segundo a fonte de p.org, algo.');
  assert.equal(h.lacunas[0], 'a fonte de p.org é antiga');
  assert.throws(() => parseReport('{"tendencias":[{"titulo":"x","fontes":[]}]}', sources, []), /nenhuma tendência/);
});

test('erro 429 mostra o motivo do fornecedor (ex.: cota do plano gratuito do Google), sem a chave', () => {
  const googleMsg = '{"error":{"code":429,"message":"You exceeded your current quota, please check your plan and billing details.","status":"RESOURCE_EXHAUSTED","details":[{"violations":[{"quotaMetric":"generativelanguage.googleapis.com/generate_content_free_tier_requests"}]}]}} key AQ.abcdefghijklmnop';
  const msg = describeProviderError('Gemini (Google)', Object.assign(new Error(googleMsg), { status: 429 }));
  assert.match(msg, /HTTP 429\)\. Detalhe do fornecedor: You exceeded your current quota/);
  assert.match(msg, /generate_content_free_tier_requests/);
  assert.doesNotMatch(msg, /abcdefghij/);
  assert.equal(describeProviderError('X', { status: 429 }), 'X: limite de uso ou cota esgotada (HTTP 429).');
});

// ---------------------------------------------------------------- conectores (formato das APIs)

test('OpenAI: citações url_citation viram [n] e buscas são registradas', async () => {
  const p = new OpenAIProvider('k', 'gpt-x', 1000);
  let sent: Record<string, unknown> = {};
  (p as unknown as { client: unknown }).client = { responses: { create: async (body: Record<string, unknown>) => {
    sent = body;
    return {
      model: 'gpt-x', usage: { input_tokens: 5, output_tokens: 7 },
      output: [
        { type: 'web_search_call', action: { type: 'search', query: 'q1' } },
        { type: 'message', content: [{ type: 'output_text', text: 'Fato um. Fato dois.', annotations: [
          { type: 'url_citation', start_index: 0, end_index: 9, url: 'https://u.org/a', title: 'UA' },
          { type: 'url_citation', start_index: 10, end_index: 19, url: 'https://u.org/b', title: 'UB' },
        ] }] },
      ],
    };
  } } };
  const r = await p.research({ prompt: 'x' });
  assert.equal((sent.tools as { type: string }[])[0]!.type, 'web_search');
  assert.equal(sent.max_tool_calls, undefined);
  await p.research({ prompt: 'x', maxSearches: 6 });
  assert.equal(sent.max_tool_calls, 6, 'o limite de buscas é enviado à OpenAI');
  assert.equal(r.text, 'Fato um. [1] Fato dois. [2]');
  assert.deepEqual(r.sources.map((s) => s.url), ['https://u.org/a', 'https://u.org/b']);
  assert.deepEqual(r.queries, ['q1']);
});

test('Gemini: posições em bytes (acentos) viram posições de caractere', async () => {
  const p = new GeminiProvider('k', 'gem', 1000);
  const part = 'Ação clínica é útil. Outra.';
  const firstEndBytes = Buffer.byteLength('Ação clínica é útil.', 'utf8');
  (p as unknown as { client: unknown }).client = { models: { generateContent: async () => ({
    modelVersion: 'gem-1', usageMetadata: { promptTokenCount: 1, candidatesTokenCount: 2 },
    candidates: [{
      content: { parts: [{ text: 'pensando', thought: true }, { text: part }] },
      groundingMetadata: {
        webSearchQueries: ['busca'],
        groundingChunks: [{ web: { uri: 'https://g.org/1', title: 'g.org' } }, { web: { uri: 'https://h.org/2', title: 'Título H' } }],
        groundingSupports: [{ segment: { partIndex: 1, startIndex: 0, endIndex: firstEndBytes }, groundingChunkIndices: [0, 1] }],
      },
    }],
  }) } };
  const r = await p.research({ prompt: 'x' });
  assert.equal(r.text, 'Ação clínica é útil. [1][2] Outra.');
  assert.deepEqual(r.sources, [{ url: 'https://g.org/1', title: 'g.org' }, { url: 'https://h.org/2', title: 'Título H' }]);
  assert.deepEqual(r.queries, ['busca']);
});

test('Gemini: link de redirecionamento do Google é trocado pelo endereço real', async () => {
  const server = http.createServer((req, res) => {
    res.writeHead(302, { location: 'https://revista.example/artigo' });
    res.end();
  });
  await new Promise<void>((ok) => server.listen(0, '127.0.0.1', ok));
  const port = (server.address() as AddressInfo).port;
  try {
    assert.equal(await resolveGoogleRedirect(`http://127.0.0.1:${port}/grounding-api-redirect/abc`), 'https://revista.example/artigo');
    assert.equal(await resolveGoogleRedirect('https://normal.org/x'), 'https://normal.org/x');
    assert.equal(await resolveGoogleRedirect('http://127.0.0.1:1/grounding-api-redirect/z', 500), 'http://127.0.0.1:1/grounding-api-redirect/z');
  } finally {
    server.close();
  }
});

test('Claude: continua após pause_turn e usa as citações dos blocos de texto', async () => {
  const p = new AnthropicProvider('k', 'claude-x', 1000);
  const calls: Record<string, unknown>[] = [];
  const replies = [
    { model: 'claude-x', stop_reason: 'pause_turn', usage: { input_tokens: 3, output_tokens: 4 }, content: [
      { type: 'server_tool_use', id: 's1', name: 'web_search', input: { query: 'tendência' } },
      { type: 'web_search_tool_result', tool_use_id: 's1', content: [] },
    ] },
    { model: 'claude-x', stop_reason: 'end_turn', usage: { input_tokens: 5, output_tokens: 6 }, content: [
      { type: 'text', text: 'Achado A.', citations: [{ type: 'web_search_result_location', url: 'https://c.org/a', title: 'CA', cited_text: '', encrypted_index: '' }] },
      { type: 'text', text: ' Sem fonte.', citations: null },
    ] },
  ];
  (p as unknown as { client: unknown }).client = { messages: { create: async (body: Record<string, unknown>) => {
    calls.push(body);
    return replies[calls.length - 1];
  } } };
  const r = await p.research({ prompt: 'x', maxSearches: 3 });
  assert.equal(calls.length, 2);
  assert.equal((calls[1]!.messages as unknown[]).length, 2, 'a continuação reenviou o que a IA já tinha feito');
  assert.equal((calls[0]!.tools as { type: string; max_uses: number }[])[0]!.max_uses, 3);
  assert.equal(r.text, 'Achado A. [1] Sem fonte.');
  assert.deepEqual(r.queries, ['tendência']);
  assert.equal(r.inputTokens, 8);
});

// ---------------------------------------------------------------- fluxo completo

class ResearchStub implements AIProvider {
  readonly vendor = 'Teste'; readonly defaultModel = 'm';
  researchCalls: ResearchInput[] = [];
  generateCalls: GenerateInput[] = [];
  failResearch = false;
  noSources = false;
  consolidation: string | (() => string) = '';
  failGenerate = false;
  research?: (input: ResearchInput) => Promise<{ text: string; sources: WebSource[]; queries: string[]; model: string; inputTokens: number; outputTokens: number }>;
  constructor(readonly id: string, readonly label: string, withSearch = true, private configured = true) {
    if (withSearch) {
      this.research = async (input) => {
        this.researchCalls.push(input);
        if (this.failResearch) throw Object.assign(new Error('fora'), { status: 503 });
        if (this.noSources) return { text: 'nada', sources: [], queries: [], model: 'm', inputTokens: 1, outputTokens: 1 };
        return {
          text: `Tendência de ${this.id} [1]. Compartilhada [2].`,
          sources: [{ url: `https://${this.id}.org/estudo`, title: `Estudo ${this.id}` }, { url: 'https://comum.org/diretriz', title: 'Diretriz' }],
          queries: [`busca ${this.id}`], model: 'm', inputTokens: 1, outputTokens: 1,
        };
      };
    }
  }
  isConfigured() { return this.configured; }
  async generate(input: GenerateInput) {
    this.generateCalls.push(input);
    if (this.failGenerate) throw Object.assign(new Error('fora'), { status: 500 });
    const text = typeof this.consolidation === 'function' ? this.consolidation() : this.consolidation;
    return { text, model: 'm', inputTokens: 1, outputTokens: 1 };
  }
  async listModels() { return []; }
}

const openai = new ResearchStub('openai', 'ChatGPT');
const gemini = new ResearchStub('gemini', 'Gemini');
const anthropic = new ResearchStub('anthropic', 'Claude');
const semBusca = new ResearchStub('local', 'IA sem busca', false);
const off = new ResearchStub('off', 'Sem chave', true, false);
const providers = new Map<string, AIProvider>([[openai.id, openai], [gemini.id, gemini], [anthropic.id, anthropic], [semBusca.id, semBusca], [off.id, off]]);

const GOOD = JSON.stringify({
  resumo: 'Panorama.',
  tendencias: [
    { titulo: 'Tendência comum', descricao: 'D', por_que_agora: 'P', evidencia: 'forte', relevancia_brasil: 'B', fontes: ['S2'], ideias: { artigo: 'Art', curso: 'Cur', post: 'Post' } },
    { titulo: 'Inventada', fontes: ['S40'] },
  ],
  lacunas: [],
});

let db: Db;
let app: FastifyInstance;
let runner: ResearchRunner;
const cookies: Record<string, string> = {};

function reset() {
  for (const p of [openai, gemini, anthropic, semBusca]) {
    p.researchCalls = []; p.generateCalls = []; p.failResearch = false; p.noSources = false; p.failGenerate = false; p.consolidation = GOOD;
  }
}

async function run(payload: Record<string, unknown>, who = 'pesq') {
  const res = await app.inject({ method: 'POST', url: '/api/trends/runs', headers: { cookie: cookies[who]! }, payload });
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  type Row = any;
  if (res.statusCode !== 202) return { res, id: '', request: null as Row, responses: [] as Row[] };
  await runner.idle();
  const id = res.json().id as string;
  const request: Row = (await db.query('SELECT * FROM ai_requests WHERE id = $1', [id])).rows[0];
  const responses: Row[] = (await db.query('SELECT provider, role, task, output, error, sources, queries FROM ai_responses WHERE request_id = $1 ORDER BY created_at, id', [id])).rows;
  return { res, id, request, responses };
}

before(async () => {
  db = createDb(DATABASE_URL);
  await db.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public;');
  await runMigrations(db, () => {});
  const config = loadConfig({ NODE_ENV: 'test', DATABASE_URL, JWT_SECRET: 'e'.repeat(40) } as NodeJS.ProcessEnv);
  runner = new ResearchRunner(db, providers);
  app = await buildServer({ config, db, providers, orchestrator: new Orchestrator(db, providers), research: runner });
  const hash = await hashPassword('senha-teste-123');
  for (const [name, perms] of [['pesq', ['ai.use']], ['outro', ['ai.use']], ['leitor', []]] as const) {
    const { rows } = await db.query<{ id: string }>(`INSERT INTO users (name, email, password_hash) VALUES ($1, $2, $3) RETURNING id`, [name, `${name}@t.local`, hash]);
    for (const p of perms) await db.query('INSERT INTO user_permissions VALUES ($1, $2)', [rows[0]!.id, p]);
    const login = await app.inject({ method: 'POST', url: '/api/auth/login', payload: { email: `${name}@t.local`, password: 'senha-teste-123' } });
    assert.equal(login.statusCode, 200);
    const c = login.cookies.find((x) => x.name === 'ivai_session')!;
    cookies[name] = `${c.name}=${c.value}`;
  }
});

after(async () => {
  await app?.close();
  await db?.end();
});

test('opções: lista quais IAs pesquisam na internet; exige permissão de usar IA', async () => {
  const res = await app.inject({ method: 'GET', url: '/api/trends/options', headers: { cookie: cookies.pesq! } });
  assert.equal(res.statusCode, 200);
  const byId = Object.fromEntries((res.json().providers as { id: string; webSearch: boolean; configured: boolean }[]).map((p) => [p.id, p]));
  assert.equal(byId.openai!.webSearch, true);
  assert.equal(byId.local!.webSearch, false);
  assert.equal(byId.off!.configured, false);
  const denied = await app.inject({ method: 'GET', url: '/api/trends/options', headers: { cookie: cookies.leitor! } });
  assert.equal(denied.statusCode, 403);
});

test('validação: área obrigatória, IA sem busca ou sem chave é recusada', async () => {
  reset();
  const base = { area: 'Dermatologia de cães', researchers: ['openai'], consolidator: 'anthropic' };
  assert.equal((await run({ ...base, area: 'x' })).res.statusCode, 400);
  assert.equal((await run({ ...base, researchers: [] })).res.statusCode, 400);
  const semBuscaRes = (await run({ ...base, researchers: ['local'] })).res;
  assert.equal(semBuscaRes.statusCode, 400);
  assert.match(semBuscaRes.json().error, /não pode pesquisar/);
  assert.equal((await run({ ...base, researchers: ['off'] })).res.statusCode, 400);
  assert.equal((await run({ ...base, consolidator: 'off' })).res.statusCode, 400);
  assert.equal((await run({ ...base, periodo: 45 })).res.statusCode, 400);
  assert.equal(openai.researchCalls.length, 0);
});

test('fluxo completo: pesquisa em paralelo, fontes unificadas, relatório só com fontes verificadas', async () => {
  reset();
  const r = await run({ area: 'Nefrologia felina', foco: 'DRC', publico: 'veterinarios', periodo: 90, researchers: ['openai', 'gemini'], consolidator: 'anthropic' });
  assert.equal(r.res.statusCode, 202);
  assert.equal(r.request.status, 'completed', r.request.error);
  assert.equal(r.request.mode, 'research');
  // Cada IA pesquisou com as instruções de pesquisa e limite de buscas.
  assert.equal(openai.researchCalls.length, 1);
  assert.match(openai.researchCalls[0]!.prompt, /Nefrologia felina/);
  assert.match(openai.researchCalls[0]!.prompt, /últimos 3 meses/);
  assert.equal(openai.researchCalls[0]!.maxSearches, 6);
  // A consolidação recebeu a lista de fontes com códigos e os textos já renumerados.
  const prompt = anthropic.generateCalls[0]!.prompt;
  assert.match(prompt, /S1: Estudo openai/);
  assert.match(prompt, /S2: Diretriz/);
  assert.match(prompt, /S3: Estudo gemini/);
  assert.match(prompt, /Tendência de gemini \[S3\]\. Compartilhada \[S2\]/);
  // Relatório: a tendência inventada saiu; "encontrada por" é calculado pelas fontes, não pela IA.
  const report = r.request.report;
  assert.equal(report.tendencias.length, 1);
  assert.deepEqual(report.tendencias[0].encontrada_por, ['openai', 'gemini']);
  assert.equal(report.tendencias[0].fontes[0].url, 'https://comum.org/diretriz');
  assert.ok(report.avisos.some((a: string) => a.includes('"Inventada"')));
  assert.equal(report.fontes.length, 3);
  assert.match(r.request.final_output, /\[Diretriz\]\(https:\/\/comum\.org\/diretriz\)/);
  // Histórico: fontes e buscas de cada IA guardadas.
  const contrib = r.responses.filter((x) => x.role === 'contribution');
  assert.equal(contrib.length, 2);
  assert.equal(contrib.find((x) => x.provider === 'openai')!.sources.length, 2);
  assert.deepEqual(contrib.find((x) => x.provider === 'gemini')!.queries, ['busca gemini']);
  // Auditoria.
  const logs = (await db.query(`SELECT action, details FROM audit_logs WHERE entity_id = $1 ORDER BY id`, [r.id])).rows;
  assert.deepEqual(logs.map((l) => l.action), ['ai.research_started', 'ai.research_finished']);
  // Aparece na lista; o detalhe pelo histórico traz as fontes de cada resposta.
  const list = await app.inject({ method: 'GET', url: '/api/trends/runs', headers: { cookie: cookies.pesq! } });
  assert.equal(list.json().runs[0].trends, 1);
  const detail = await app.inject({ method: 'GET', url: `/api/ai/requests/${r.id}`, headers: { cookie: cookies.pesq! } });
  assert.ok(detail.json().responses.some((x: { sources: unknown[] | null }) => x.sources?.length === 2));
  assert.equal(detail.json().request.report.tendencias.length, 1);
});

test('IA que falha ou responde sem fontes fica de fora com aviso; as outras seguem', async () => {
  reset();
  gemini.failResearch = true;
  anthropic.noSources = true;
  const r = await run({ area: 'Ortopedia', researchers: ['openai', 'gemini', 'anthropic'], consolidator: 'openai' });
  assert.equal(r.request.status, 'completed', r.request.error);
  const avisos: string[] = r.request.report.avisos;
  assert.ok(avisos.some((a) => a.startsWith('Gemini não concluiu')));
  assert.ok(avisos.some((a) => a.includes('Claude respondeu sem apontar')));
  assert.ok(!openai.generateCalls[0]!.prompt.includes('Pesquisa feita por Claude'));
  assert.ok(r.responses.some((x) => x.provider === 'gemini' && x.error?.includes('503')));
});

test('se todas as IAs falham na pesquisa, a pesquisa falha sem consolidar', async () => {
  reset();
  openai.failResearch = true;
  const r = await run({ area: 'Ortopedia', researchers: ['openai'], consolidator: 'anthropic' });
  assert.equal(r.request.status, 'failed');
  assert.match(r.request.error, /Nenhuma IA concluiu/);
  assert.equal(anthropic.generateCalls.length, 0);
});

test('consolidação fora do formato: outra IA tenta uma vez; se falhar de novo, as pesquisas ficam salvas', async () => {
  reset();
  anthropic.consolidation = 'Não consegui organizar.';
  const ok = await run({ area: 'Oncologia', researchers: ['openai'], consolidator: 'anthropic' });
  assert.equal(ok.request.status, 'completed');
  assert.equal(anthropic.generateCalls.length, 1);
  assert.equal(openai.generateCalls.length, 1, 'a substituta (primeira outra IA configurada) consolidou');
  assert.ok(ok.responses.some((x) => x.task === 'Consolidação (IA substituta)'));

  reset();
  anthropic.failGenerate = true;
  openai.consolidation = '{"tendencias": []}';
  const bad = await run({ area: 'Oncologia', researchers: ['openai'], consolidator: 'anthropic' });
  assert.equal(bad.request.status, 'failed');
  assert.match(bad.request.error, /consolidação falhou: ChatGPT: nenhuma tendência/);
  assert.ok(bad.responses.some((x) => x.role === 'contribution' && x.output));
  assert.ok(bad.responses.some((x) => x.role === 'final' && x.error?.includes('HTTP 500')));
});

test('quem não tem permissão de histórico só vê as próprias pesquisas', async () => {
  const mine = await app.inject({ method: 'GET', url: '/api/trends/runs', headers: { cookie: cookies.outro! } });
  assert.equal(mine.json().runs.length, 0);
});
