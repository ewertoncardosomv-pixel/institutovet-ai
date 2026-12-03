/**
 * Testes do módulo de Artigos (linha de produção em sequência) contra PostgreSQL real.
 * As IAs são dublês que respondem conforme o papel da etapa.
 */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import type { FastifyInstance } from 'fastify';
import { loadConfig } from '../src/config.js';
import { createDb, type Db } from '../src/lib/db.js';
import { runMigrations } from '../src/lib/migrator.js';
import { buildServer } from '../src/server.js';
import { Orchestrator } from '../src/ai/orchestrator.js';
import { PipelineRunner } from '../src/ai/pipeline.js';
import { hashPassword } from '../src/lib/passwords.js';
import { VERIFY_MARKER, countMarkers, splitFinalOutput } from '../src/articles/templates.js';
import type { AIProvider, GenerateInput } from '../src/ai/types.js';

const DATABASE_URL = process.env.TEST_DATABASE_URL;
if (!DATABASE_URL) throw new Error('Defina TEST_DATABASE_URL para rodar os testes.');

class RoleStub implements AIProvider {
  readonly vendor = 'Teste'; readonly defaultModel = 'm';
  calls: { role: string; input: GenerateInput }[] = [];
  fail = false;
  finalWithoutMarker = false;
  constructor(readonly id: string, readonly label: string, private configured = true) {}
  isConfigured() { return this.configured; }
  async generate(input: GenerateInput) {
    const role = /Seu papel: ([A-ZÇÃÉ()]+)/.exec(input.system ?? '')?.[1] ?? '?';
    const isFinal = /versão final/.test(input.system ?? '');
    this.calls.push({ role: isFinal ? 'FINAL' : role, input });
    if (this.fail) throw Object.assign(new Error('fora do ar'), { status: 503 });
    const ok = (text: string) => ({ text, model: 'm', inputTokens: 10, outputTokens: 10 });
    if (role.startsWith('PESQUISADOR')) return ok(`ESBOCO-DE-${this.id}`);
    if (role.startsWith('REVISOR')) return ok(`REVISAO-DE-${this.id}: trocar dose [CONFERIR DOSE]`);
    if (isFinal) {
      return ok(this.finalWithoutMarker
        ? '# Título Final\n\nTexto final sem marcador.'
        : `# Título Final\n\nTexto final com dose 2 mg/kg [CONFERIR DOSE] e afirmação [FONTE NECESSÁRIA].\n\n${VERIFY_MARKER}\n- Conferir a dose de 2 mg/kg\n- Buscar fonte para a afirmação`);
    }
    return ok(`# Rascunho\n\nREDACAO-DE-${this.id}`);
  }
  async listModels() { return []; }
}

const gemini = new RoleStub('gemini', 'Gemini');
const anthropic = new RoleStub('anthropic', 'Claude');
const openai = new RoleStub('openai', 'ChatGPT');
const off = new RoleStub('off', 'Sem chave', false);
const providers = new Map<string, AIProvider>([[gemini.id, gemini], [anthropic.id, anthropic], [openai.id, openai], [off.id, off]]);

let db: Db;
let app: FastifyInstance;
let runner: PipelineRunner;
const cookies: Record<string, string> = {};

function reset() { for (const p of [gemini, anthropic, openai]) { p.calls = []; p.fail = false; p.finalWithoutMarker = false; } }

async function run(payload: Record<string, unknown>, who = 'editor') {
  const res = await app.inject({ method: 'POST', url: '/api/articles/runs', headers: { cookie: cookies[who]! }, payload });
  if (res.statusCode !== 202) return { res };
  await runner.idle();
  const id = res.json().id as string;
  const request = (await db.query('SELECT * FROM ai_requests WHERE id = $1', [id])).rows[0];
  const responses = (await db.query('SELECT provider, role, task, output, error FROM ai_responses WHERE request_id = $1 ORDER BY created_at, id', [id])).rows;
  const content = (await db.query('SELECT * FROM content_items WHERE source_request_id = $1', [id])).rows;
  return { res, id, request, responses, content };
}

before(async () => {
  db = createDb(DATABASE_URL);
  await db.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public;');
  await runMigrations(db, () => {});
  const config = loadConfig({ NODE_ENV: 'test', DATABASE_URL, JWT_SECRET: 'd'.repeat(40) } as NodeJS.ProcessEnv);
  runner = new PipelineRunner(db, providers);
  app = await buildServer({ config, db, providers, orchestrator: new Orchestrator(db, providers), pipelines: runner });
  const hash = await hashPassword('senha-teste-123');
  for (const [name, perms] of [['editor', ['ai.use', 'content.edit']], ['soIa', ['ai.use']]] as const) {
    const { rows } = await db.query<{ id: string }>(`INSERT INTO users (name, email, password_hash) VALUES ($1, $2, $3) RETURNING id`, [name, `${name}@t.local`, hash]);
    for (const p of perms) await db.query('INSERT INTO user_permissions VALUES ($1, $2)', [rows[0]!.id, p]);
    const login = await app.inject({ method: 'POST', url: '/api/auth/login', payload: { email: `${name}@t.local`, password: 'senha-teste-123' } });
    cookies[name] = `ivai_session=${login.cookies.find((c) => c.name === 'ivai_session')!.value}`;
  }
});

after(async () => {
  await app.close();
  await db.end();
});

test('separação do texto final e contagem de marcações', () => {
  const s = splitFinalOutput(`# A\n\ntexto [FONTE NECESSÁRIA]\n${VERIFY_MARKER}\n- item`);
  assert.equal(s.body, '# A\n\ntexto [FONTE NECESSÁRIA]');
  assert.equal(s.verification, '- item');
  assert.deepEqual(splitFinalOutput('só texto'), { body: 'só texto', verification: '' });
  assert.deepEqual(countMarkers('a [FONTE NECESSÁRIA] b [CONFERIR DOSE] c [CONFERIR DOSE]'), { fonte: 1, dose: 2 });
});

test('lista de roteiros não expõe as instruções internas', async () => {
  const r = await app.inject({ url: '/api/articles/templates', headers: { cookie: cookies.editor! } });
  const t = r.json().templates;
  assert.deepEqual(t.map((x: { id: string }) => x.id), ['revisao', 'caso', 'tutores', 'resumo']);
  assert.ok(!JSON.stringify(t).includes('REGRAS INEGOCIÁVEIS'));
  assert.deepEqual(t[0].steps.map((s: { key: string }) => s.key), ['pesquisa', 'redacao', 'revisao', 'final']);
});

test('linha completa: cada etapa recebe a anterior e o resultado vira rascunho com pontos a verificar', async () => {
  reset();
  const r = await run({ templateId: 'revisao', inputs: { tema: 'DDIV em cães', referencias: 'Autor X. Revista Y, 2020.', tamanho: 'curto', intruso: 'ignorar' } });
  assert.equal(r.res.statusCode, 202, r.res.body);
  assert.equal(r.request.status, 'completed');
  assert.equal(r.request.mode, 'pipeline');
  assert.equal(r.request.template, 'revisao');
  assert.deepEqual(r.request.inputs, { tema: 'DDIV em cães', referencias: 'Autor X. Revista Y, 2020.', tamanho: 'curto' }, 'campo fora do roteiro é descartado');

  // Ordem e IA sugerida de cada etapa
  assert.deepEqual(r.responses!.map((x) => `${x.role}:${x.provider}`), ['contribution:gemini', 'contribution:anthropic', 'review:openai', 'final:anthropic']);
  // Encadeamento
  const redacao = anthropic.calls.find((c) => c.role.startsWith('REDATOR') )!.input.prompt;
  assert.match(redacao, /ESBOCO-DE-gemini/);
  assert.match(openai.calls[0]!.input.prompt, /REDACAO-DE-anthropic/);
  const final = anthropic.calls.find((c) => c.role === 'FINAL')!.input.prompt;
  assert.match(final, /REDACAO-DE-anthropic/);
  assert.match(final, /REVISAO-DE-openai/);
  // Regras e referências chegam a todas as etapas
  for (const p of [gemini, anthropic, openai]) {
    for (const c of p.calls) {
      assert.match(c.input.system!, /Nunca invente referências/);
      assert.match(c.input.prompt, /Autor X\. Revista Y, 2020\./);
    }
  }
  // Rascunho criado
  assert.equal(r.content!.length, 1);
  const item = r.content![0];
  assert.equal(item.status, 'draft');
  assert.equal(item.title, 'Título Final');
  assert.ok(!item.body.includes(VERIFY_MARKER));
  assert.match(item.verification_notes, /Conferir a dose/);
  const rev = await db.query('SELECT version FROM content_revisions WHERE item_id = $1', [item.id]);
  assert.equal(rev.rowCount, 1);
});

test('IA de uma etapa falha: a substituta assume e as duas tentativas ficam registradas', async () => {
  reset();
  openai.fail = true;
  const r = await run({ templateId: 'tutores', inputs: { tema: 'Cão arrastando as patas' } });
  assert.equal(r.request.status, 'completed');
  const reviews = r.responses!.filter((x) => x.role === 'review');
  assert.equal(reviews.length, 2);
  assert.match(reviews[0].error, /HTTP 503/);
  assert.equal(reviews[1].task, 'Revisão crítica (IA substituta)');
  assert.ok(reviews[1].output);
});

test('etapa falha mesmo com substituta: a linha para, nada é criado e as etapas seguintes não rodam', async () => {
  reset();
  gemini.fail = true;
  anthropic.fail = true;
  openai.fail = true;
  const r = await run({ templateId: 'revisao', inputs: { tema: 'Tema' } });
  assert.equal(r.request.status, 'failed');
  assert.match(r.request.error, /Pesquisa e esboço/);
  assert.equal(r.content!.length, 0);
  assert.ok(r.responses!.every((x) => x.role === 'contribution'), 'só a primeira etapa foi tentada');
});

test('IA final sem o marcador: rascunho criado com aviso para revisar o texto inteiro', async () => {
  reset();
  anthropic.finalWithoutMarker = true;
  const r = await run({ templateId: 'resumo', inputs: { estudo: 'Autor Z. Estudo. 2021.', texto: 'Resumo do estudo.' } });
  assert.equal(r.request.status, 'completed');
  assert.match(r.content![0].verification_notes, /não separou a lista/);
});

test('validações: campo obrigatório, opção inválida, IA sem chave e permissão', async () => {
  const missing = await run({ templateId: 'caso', inputs: { titulo: 'x' } });
  assert.equal(missing.res.statusCode, 400);
  assert.match(missing.res.json().error, /Paciente/);
  const badOption = await run({ templateId: 'revisao', inputs: { tema: 'x', tamanho: 'gigante' } });
  assert.equal(badOption.res.statusCode, 400);
  const offAi = await run({ templateId: 'revisao', inputs: { tema: 'x' }, assignment: { redacao: 'off' } });
  assert.equal(offAi.res.statusCode, 400);
  const noPerm = await run({ templateId: 'revisao', inputs: { tema: 'x' } }, 'soIa');
  assert.equal(noPerm.res.statusCode, 403);
  const unknown = await run({ templateId: 'nao-existe', inputs: {} });
  assert.equal(unknown.res.statusCode, 404);
});

test('escolha manual de IA por etapa é respeitada', async () => {
  reset();
  const r = await run({ templateId: 'revisao', inputs: { tema: 'x' }, assignment: { pesquisa: 'openai', redacao: 'gemini', revisao: 'anthropic', final: 'gemini' } });
  assert.deepEqual(r.responses!.map((x) => x.provider), ['openai', 'gemini', 'anthropic', 'gemini']);
});

test('relato de caso proíbe acrescentar dados não informados', async () => {
  reset();
  await run({ templateId: 'caso', inputs: { titulo: 'Caso', paciente: 'Cão, SRD, 8 anos, macho', historico: 'Paraparesia aguda.', tratamento: 'Cirurgia.' } });
  assert.match(gemini.calls[0]!.input.prompt, /Não acrescente exames, resultados, datas ou condutas/);
});
