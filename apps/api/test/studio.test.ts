/** AI Studio, semana 1. IAs simuladas; conteúdo veterinário abaixo é só dado de teste. */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import type { FastifyInstance } from 'fastify';
import { loadConfig } from '../src/config.js';
import { createDb, type Db } from '../src/lib/db.js';
import { runMigrations } from '../src/lib/migrator.js';
import { buildServer } from '../src/server.js';
import { Orchestrator } from '../src/ai/orchestrator.js';
import { hashPassword } from '../src/lib/passwords.js';
import type { AIProvider, GenerateInput, ResearchInput } from '../src/ai/types.js';
import { checkCalculations, parseNumber } from '../src/studio/checks.js';
import { extractJson, FormatError } from '../src/studio/script.js';
import { StudioRunner } from '../src/studio/agent.js';
import { createSceneDrafts } from '../src/studio/scenes.js';
import { scriptSchema } from '../src/studio/script.js';

const DATABASE_URL = process.env.TEST_DATABASE_URL;
if (!DATABASE_URL) throw new Error('Defina TEST_DATABASE_URL para rodar os testes.');

const PLAN = { titulo: 'Fluidoterapia em cães', publico: 'veterinários', objetivos: ['Calcular a taxa de manutenção'], capitulos: [{ titulo: 'Abertura', objetivo: '', minutos: 2, pontos: ['caso'] }, { titulo: 'Cálculo', objetivo: '', minutos: 3, pontos: ['manutenção'] }] };
const fala = (n: number) => Array.from({ length: n }, (_, i) => `palavra${i}`).join(' ');
const SCRIPT = {
  titulo: 'Fluidoterapia em cães',
  capitulos: [
    { titulo: 'Abertura', trechos: [{ fala: fala(140), visual: { tipo: 'avatar', descricao: 'professor', texto_tela: '', formula: '' }, fontes: [] }] },
    { titulo: 'Cálculo', trechos: [
      { fala: `${fala(250)} A dose é de 60 mL/kg/dia [CONFERIR DOSE].`, visual: { tipo: 'quadro', descricao: 'conta', texto_tela: '60 mL/kg × 10 kg = 650 mL', formula: '' }, fontes: ['S1'] },
      { fala: fala(300), visual: { tipo: 'slide', descricao: 'resumo', texto_tela: '', formula: '' }, fontes: ['S9'] },
    ] },
  ],
  exercicios: [{ pergunta: 'Qual a taxa?', alternativas: ['a', 'b'], resposta: 'a', explicacao: '' }],
};
const REVIEW = { resumo: 'Bom, com um erro de conta.', problemas: [{ trecho: 'c2t1', gravidade: 'alta', tipo: 'calculo', descricao: '60 × 10 = 600, não 650.', sugestao: 'Corrigir.' }] };

class Stub implements AIProvider {
  readonly vendor = 'T'; readonly defaultModel = 'm';
  calls: { kind: string; input: GenerateInput }[] = [];
  badFormatOnce = false;
  constructor(readonly id: string, readonly label: string, private canSearch: boolean, private configured = true) {}
  isConfigured() { return this.configured; }
  async generate(input: GenerateInput) {
    const kind = input.system?.includes('pedagogo') ? 'plano' : input.system?.includes('roteirista') ? 'roteiro' : input.system?.includes('revisor') ? 'revisao' : 'outro';
    this.calls.push({ kind, input });
    if (kind === 'roteiro' && this.badFormatOnce) { this.badFormatOnce = false; return { text: 'Aqui está o roteiro: (sem JSON)', model: 'm', inputTokens: 100, outputTokens: 100 }; }
    const data = kind === 'plano' ? PLAN : kind === 'roteiro' ? SCRIPT : REVIEW;
    return { text: '```json\n' + JSON.stringify(data) + '\n```', model: 'm', inputTokens: 1000, outputTokens: 500 };
  }
  async listModels() { return []; }
  research?: (input: ResearchInput) => Promise<{ text: string; sources: { url: string; title: string }[]; queries: string[]; model: string; inputTokens: number; outputTokens: number }>;
}
const claude = new Stub('anthropic', 'Claude', true);
claude.research = async () => ({ text: 'A manutenção é 40 a 60 mL/kg/dia [1].', sources: [{ url: 'https://exemplo.org/diretriz', title: 'Diretriz de fluidoterapia' }], queries: ['fluidoterapia'], model: 'm', inputTokens: 2000, outputTokens: 800 });
const gpt = new Stub('openai', 'ChatGPT', false);

let db: Db;
let app: FastifyInstance;
let runner: StudioRunner;
const cookies: Record<string, string> = {};
const call = (who: string, method: string, url: string, payload?: unknown) =>
  app.inject({ method: method as 'GET', url: `/api/studio${url}`, headers: { cookie: cookies[who]! }, payload: payload as object });
const ids: Record<string, string> = {};

before(async () => {
  db = createDb(DATABASE_URL);
  await db.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public;');
  await runMigrations(db, () => {});
  const config = loadConfig({ NODE_ENV: 'test', DATABASE_URL, JWT_SECRET: 's'.repeat(40) } as NodeJS.ProcessEnv);
  const providers = new Map<string, AIProvider>([[claude.id, claude], [gpt.id, gpt]]);
  runner = new StudioRunner(db, providers);
  app = await buildServer({ config, db, providers, orchestrator: new Orchestrator(db, providers), studio: runner });
  const hash = await hashPassword('senha-teste-123');
  for (const [name, superadmin, perms] of [
    ['admin', true, []], ['produtor', false, ['studio.produce']], ['coord', false, ['studio.produce', 'studio.teachers']], ['outro', false, []],
  ] as [string, boolean, string[]][]) {
    const { rows } = await db.query<{ id: string }>(`INSERT INTO users (name, email, password_hash, is_superadmin) VALUES ($1, $2, $3, $4) RETURNING id`, [name, `${name}@t.local`, hash, superadmin]);
    for (const p of perms) await db.query('INSERT INTO user_permissions VALUES ($1, $2)', [rows[0]!.id, p]);
    const login = await app.inject({ method: 'POST', url: '/api/auth/login', payload: { email: `${name}@t.local`, password: 'senha-teste-123' } });
    cookies[name] = `ivai_session=${login.cookies.find((c) => c.name === 'ivai_session')!.value}`;
  }
});

after(async () => {
  await runner?.idle();
  await app?.close();
  await db?.end();
});

async function waitStatus(id: string, statuses: string[]) {
  await runner.idle();
  const l = (await call('admin', 'GET', `/lessons/${id}`)).json();
  assert.ok(statuses.includes(l.lesson.status), `status ${l.lesson.status} (${l.lesson.error ?? ''})`);
  return l;
}

test('cenas são derivadas deterministicamente do roteiro aprovado', () => {
  const scenes = createSceneDrafts(scriptSchema.parse(SCRIPT));
  assert.equal(scenes.length, 3);
  assert.equal(scenes[0]!.sequence, 1);
  assert.equal(scenes[0]!.chapterIndex, 0);
  assert.equal(scenes[0]!.segmentIndex, 0);
  assert.equal(scenes[0]!.estimatedSeconds, 60);
  assert.equal(scenes[1]!.visualType, 'quadro');
  assert.deepEqual(scenes[1]!.sourceCodes, ['S1']);
  assert.equal(scenes.reduce((n, scene) => n + scene.estimatedSeconds, 0), 60 + 111 + 129);
  assert.throws(() => createSceneDrafts(scriptSchema.parse(SCRIPT), 20), /Ritmo de narração inválido/);
});

test('conferência de contas e unidades', () => {
  const st = (t: string) => checkCalculations(t, 'x').map((c) => c.status);
  assert.deepEqual(st('10 mg/kg × 12 kg = 120 mg'), ['ok']);
  assert.deepEqual(st('10 mg/kg × 12 kg = 100 mg'), ['erro_conta']);
  assert.deepEqual(st('10 mg/kg × 12 kg = 120 mL'), ['erro_unidade']);
  assert.deepEqual(st('2,5 mg/kg × 4 kg = 10 mg'), ['ok']);
  assert.deepEqual(st('500 mL / 24 h = 20,8 mL/h'), ['ok']);
  assert.deepEqual(st('1 g / 4 mL = 250 mg/mL'), ['ok'], 'converte g em mg');
  assert.deepEqual(st('60 mL/kg/dia × 10 kg = 600 mL/dia'), ['ok']);
  assert.deepEqual(st('3 x 4 = 12'), ['ok']);
  assert.deepEqual(st('3 x 4 = 13'), ['erro_conta']);
  assert.deepEqual(st('2 comprimidos × 3 = 6 comprimidos'), ['nao_conferivel']);
  assert.deepEqual(st('Sem contas aqui, só 10 mg/kg.'), []);
  assert.equal(parseNumber('1.250,5'), 1250.5); assert.equal(parseNumber('1.000'), 1000); assert.equal(parseNumber('0.5'), 0.5);
  assert.deepEqual(extractJson('texto ```json\n{"a":1}\n``` fim'), { a: 1 });
  assert.throws(() => extractJson('nada'), FormatError);
});

test('professores: permissão, autorização de imagem e voz antes do avatar, revogação', async () => {
  assert.equal((await call('produtor', 'POST', '/teachers', { name: 'Prof. Teste' })).statusCode, 403);
  assert.equal((await call('coord', 'POST', '/teachers', { name: 'Prof. Teste', heygen_avatar_id: 'av1' })).statusCode, 409);
  const t = await call('coord', 'POST', '/teachers', { name: 'Prof. Teste Silva', specialty: 'Neurologia' });
  assert.equal(t.statusCode, 201, t.body);
  ids.teacher = t.json().teacher.id;
  const v = t.json().teacher.version;
  assert.equal((await call('coord', 'PATCH', `/teachers/${ids.teacher}`, { version: v, heygen_avatar_id: 'av1' })).statusCode, 409);
  assert.equal((await call('coord', 'POST', `/teachers/${ids.teacher}/consents`, { document_ref: 'x', signed_on: '2026-11-17' })).statusCode, 400);
  const c = await call('coord', 'POST', `/teachers/${ids.teacher}/consents`, { document_ref: 'Termo assinado, arquivo RH', signed_on: '2026-11-17' });
  assert.equal(c.statusCode, 201);
  const p = await call('coord', 'PATCH', `/teachers/${ids.teacher}`, { version: v, heygen_avatar_id: 'av1', heygen_voice_id: 'vz1' });
  assert.equal(p.statusCode, 200, p.body);
  assert.equal(p.json().teacher.heygen_avatar_id, 'av1');
  assert.equal((await call('coord', 'POST', `/consents/${c.json().consent.id}/revoke`, { note: 'pedido do professor' })).statusCode, 200);
  const d = (await call('produtor', 'GET', `/teachers/${ids.teacher}`)).json();
  assert.equal(d.teacher.heygen_avatar_id, '', 'sem autorização, o avatar sai do cadastro');
  assert.ok(d.consents[0].revoked_at);
});

test('produção das etapas 1 a 6 com conferência automática que bloqueia a aprovação', async () => {
  assert.equal((await call('outro', 'POST', '/lessons', { topic: 'x', duration_min: 5, modality: 'ilustrada' })).statusCode, 403);
  gpt.badFormatOnce = true;
  const r = await call('produtor', 'POST', '/lessons', {
    topic: 'Fluidoterapia de manutenção em cães', duration_min: 5, modality: 'whiteboard', teacher_id: ids.teacher,
    references_text: 'DiBartola, Fluid Therapy, 4ª ed.', objectives: 'Calcular a taxa de manutenção',
  });
  assert.equal(r.statusCode, 201, r.body);
  ids.lesson = r.json().lesson.id;
  const l = await waitStatus(ids.lesson!, ['aguardando_aprovacao']);
  assert.deepEqual(l.steps.slice(0, 6).map((s: { status: string }) => s.status), ['concluida', 'concluida', 'concluida', 'concluida', 'concluida', 'aguardando']);
  assert.equal(l.steps[6].status, 'pendente');
  assert.equal(l.steps[9].status, 'nao_se_aplica', 'quadro branco não tem avatar');
  assert.equal(l.steps[1].provider, 'anthropic'); assert.equal(l.steps[2].provider, 'openai'); assert.equal(l.steps[4].provider, 'anthropic');
  assert.equal(l.research.sources[0].id, 'S1');
  assert.match(l.research.text, /\[S1\]/);
  assert.equal(l.script.version, 1);
  const checks = l.script.checks;
  assert.equal(checks.pendingMarkers, 1);
  assert.ok(checks.calculations.some((c: { status: string }) => c.status === 'erro_conta'));
  assert.deepEqual(checks.unknownSources, [{ segment: 'c2t2', code: 'S9' }]);
  assert.equal(checks.words, 140 + 250 + 8 + 300);
  assert.equal(checks.blocking.length, 3);
  assert.equal(l.review.problemas[0].gravidade, 'alta');
  // Formato errado na 1ª resposta do roteiro: houve UMA correção.
  assert.equal(gpt.calls.filter((c) => c.kind === 'roteiro').length, 2);
  // Prompt do roteiro leva a pesquisa e a referência do professor.
  const scriptCall = gpt.calls.find((c) => c.kind === 'roteiro')!;
  assert.match(scriptCall.input.prompt, /R1\. DiBartola/); assert.match(scriptCall.input.prompt, /Diretriz de fluidoterapia/);
  assert.equal((await call('admin', 'POST', `/lessons/${ids.lesson}/approve`, { version: 1 })).statusCode, 409);
});

test('edição pelo professor vira nova versão; aprovação exige observação quando há problema grave', async () => {
  const fixed = structuredClone(SCRIPT);
  fixed.capitulos[1]!.trechos[0]!.fala = `${fala(250)} A dose é de 60 mL/kg/dia.`;
  fixed.capitulos[1]!.trechos[0]!.visual.texto_tela = '60 mL/kg × 10 kg = 600 mL';
  fixed.capitulos[1]!.trechos[1]!.fontes = ['R1'];
  assert.equal((await call('produtor', 'POST', `/lessons/${ids.lesson}/scripts`, { baseVersion: 0, content: fixed })).statusCode, 400);
  const e = await call('produtor', 'POST', `/lessons/${ids.lesson}/scripts`, { baseVersion: 1, content: fixed });
  assert.equal(e.statusCode, 201, e.body);
  assert.equal(e.json().script.version, 2);
  assert.deepEqual(e.json().script.checks.blocking, []);
  assert.equal((await call('produtor', 'POST', `/lessons/${ids.lesson}/scripts`, { baseVersion: 1, content: fixed })).statusCode, 409, 'versão desatualizada');
  assert.equal((await call('produtor', 'POST', `/lessons/${ids.lesson}/approve`, { version: 2 })).statusCode, 403);
  assert.equal((await call('admin', 'POST', `/lessons/${ids.lesson}/approve`, { version: 1, note: 'conferido tudo' })).statusCode, 409, 'só a versão mais recente');
  const noNote = await call('admin', 'POST', `/lessons/${ids.lesson}/approve`, { version: 2 });
  assert.equal(noNote.statusCode, 409); assert.match(noNote.json().error, /gravidade alta/);
  const ok = await call('admin', 'POST', `/lessons/${ids.lesson}/approve`, { version: 2, note: 'Conta corrigida para 600 mL; dose conferida no DiBartola.' });
  assert.equal(ok.statusCode, 200, ok.body);
  const l = (await call('produtor', 'GET', `/lessons/${ids.lesson}`)).json();
  assert.equal(l.lesson.status, 'roteiro_aprovado');
  assert.equal(l.steps[5].status, 'concluida');
  assert.ok(l.scripts.find((s: { version: number }) => s.version === 2).approved_at);
  assert.equal((await call('produtor', 'POST', `/lessons/${ids.lesson}/scripts`, { baseVersion: 2, content: fixed })).statusCode, 409, 'aprovado fica congelado');
  assert.equal((await call('produtor', 'POST', `/lessons/${ids.lesson}/redo`, { fromStep: 4 })).statusCode, 409);
});

test('falha numa etapa e retomada sem refazer o que já foi feito; custo da aula', async () => {
  const r = await call('produtor', 'POST', '/lessons', { topic: 'Síndrome vestibular em gatos', duration_min: 5, modality: 'ilustrada', ai_choices: { pesquisa: 'openai' } });
  const id = r.json().lesson.id;
  const failed = await waitStatus(id, ['falhou']);
  assert.equal(failed.steps[1].status, 'falhou');
  assert.match(failed.lesson.error, /pesquisa/);
  assert.equal((await call('produtor', 'PATCH', `/lessons/${id}`, { ai_choices: { pesquisa: 'nao-existe' } })).statusCode, 400);
  assert.equal((await call('produtor', 'PATCH', `/lessons/${id}`, { ai_choices: { pesquisa: 'anthropic' } })).statusCode, 200);
  const planCallsBefore = gpt.calls.filter((c) => c.kind === 'plano').length;
  assert.equal((await call('produtor', 'POST', `/lessons/${id}/start`)).statusCode, 202);
  const done = await waitStatus(id, ['aguardando_aprovacao']);
  assert.equal(gpt.calls.filter((c) => c.kind === 'plano').length, planCallsBefore + 1);
  // Refazer a partir do roteiro gera a versão 2 sem repetir pesquisa e plano.
  const researchBefore = done.steps[1].finishedAt;
  assert.equal((await call('produtor', 'POST', `/lessons/${id}/redo`, { fromStep: 4 })).statusCode, 202);
  const redone = await waitStatus(id, ['aguardando_aprovacao']);
  assert.equal(redone.script.version, 2);
  assert.equal(redone.steps[1].finishedAt, researchBefore);
  assert.equal(redone.cost.unpriced, true);
  await db.query(`INSERT INTO ai_model_prices (model, input_usd_per_mtok, output_usd_per_mtok) VALUES ('m', 1, 10)`);
  const priced = (await call('produtor', 'GET', `/lessons/${id}`)).json();
  assert.equal(priced.cost.unpriced, false);
  assert.ok(priced.cost.aiUsd > 0);
});

test('aula que estava produzindo quando o sistema desligou fica marcada para continuar', async () => {
  const { rows } = await db.query(`INSERT INTO studio_lessons (topic, duration_min, modality, ai_choices, status) VALUES ('teste', 5, 'ilustrada', '{}', 'produzindo') RETURNING id`);
  await db.query(`INSERT INTO studio_steps (lesson_id, step, status) VALUES ($1, 2, 'executando')`, [rows[0].id]);
  await new StudioRunner(db, new Map()).recoverInterrupted();
  const l = (await db.query('SELECT status, error FROM studio_lessons WHERE id = $1', [rows[0].id])).rows[0];
  assert.equal(l.status, 'falhou'); assert.match(l.error, /Continuar/);
});
