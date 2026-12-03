/**
 * Testes do agente diretor (modo colaborativo) contra PostgreSQL real.
 * As IAs são dublês de teste que respondem conforme a etapa — servem para validar
 * o fluxo (planejamento, execução, revisão cruzada, consolidação, falhas), não as IAs reais.
 */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import type { FastifyInstance } from 'fastify';
import { loadConfig } from '../src/config.js';
import { createDb, type Db } from '../src/lib/db.js';
import { runMigrations } from '../src/lib/migrator.js';
import { buildServer } from '../src/server.js';
import { Orchestrator, parsePlan } from '../src/ai/orchestrator.js';
import { hashPassword } from '../src/lib/passwords.js';
import type { AIProvider, GenerateInput, GenerateResult } from '../src/ai/types.js';

const DATABASE_URL = process.env.TEST_DATABASE_URL;
if (!DATABASE_URL) throw new Error('Defina TEST_DATABASE_URL para rodar os testes.');

type Behavior = {
  plan?: string | 'fail';
  contribution?: 'fail';
  final?: 'fail';
};

class ScriptedProvider implements AIProvider {
  readonly vendor = 'Teste';
  calls: { stage: string; input: GenerateInput }[] = [];
  constructor(readonly id: string, readonly label: string, public behavior: Behavior = {}, private configured = true) {}
  readonly defaultModel = 'modelo-teste';
  isConfigured() { return this.configured; }
  async generate(input: GenerateInput): Promise<GenerateResult> {
    const stage = /## ETAPA: (\S+)/.exec(input.prompt)?.[1] ?? '?';
    this.calls.push({ stage, input });
    const ok = (text: string) => ({ text, model: 'modelo-teste', inputTokens: 10, outputTokens: 20 });
    if (stage === 'PLANEJAMENTO') {
      if (this.behavior.plan === 'fail') throw Object.assign(new Error('quota'), { status: 429 });
      return ok(this.behavior.plan ?? '{}');
    }
    if (stage === 'EXECUÇÃO') {
      if (this.behavior.contribution === 'fail') throw Object.assign(new Error('down'), { status: 503 });
      return ok(`Contribuição de ${this.id}`);
    }
    if (stage === 'REVISÃO') return ok(`Revisão de ${this.id}: nota 8`);
    if (stage === 'CONSOLIDAÇÃO') {
      if (this.behavior.final === 'fail') throw Object.assign(new Error('down'), { status: 500 });
      return ok(`RESPOSTA FINAL por ${this.id}`);
    }
    throw new Error(`etapa inesperada: ${stage}`);
  }
  async listModels() { return []; }
}

let db: Db;
let app: FastifyInstance;
let orchestrator: Orchestrator;
let cookie: string;
const A = new ScriptedProvider('alfa', 'IA Alfa');
const B = new ScriptedProvider('beta', 'IA Beta');
const C = new ScriptedProvider('gama', 'IA Gama');
const OFF = new ScriptedProvider('off', 'IA Sem Chave', {}, false);
const providers = new Map<string, AIProvider>([[A.id, A], [B.id, B], [C.id, C], [OFF.id, OFF]]);

const config = loadConfig({ NODE_ENV: 'test', DATABASE_URL, JWT_SECRET: 'y'.repeat(40) } as NodeJS.ProcessEnv);

function reset() {
  for (const p of [A, B, C]) { p.calls = []; p.behavior = {}; }
}

async function collaborate(payload: Record<string, unknown>) {
  const res = await app.inject({ method: 'POST', url: '/api/ai/collaborations', headers: { cookie }, payload });
  assert.equal(res.statusCode, 202, res.body);
  await orchestrator.idle();
  const detail = await app.inject({ url: `/api/ai/requests/${res.json().id}`, headers: { cookie } });
  return detail.json() as {
    request: { status: string; phase: string; final_output: string | null; error: string | null; plan: { assignments: { provider: string; task: string }[]; source: string }; participants: string[] };
    responses: { provider: string; role: string; output: string | null; error: string | null; task: string | null }[];
  };
}

const plan = (obj: unknown) => JSON.stringify(obj);

before(async () => {
  db = createDb(DATABASE_URL);
  await db.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public;');
  await runMigrations(db, () => {});
  orchestrator = new Orchestrator(db, providers);
  app = await buildServer({ config, db, providers, orchestrator });
  await db.query(`INSERT INTO users (name, email, password_hash, is_superadmin) VALUES ('Admin', 'a@t.local', $1, true)`, [await hashPassword('senha-admin-123')]);
  const login = await app.inject({ method: 'POST', url: '/api/auth/login', payload: { email: 'a@t.local', password: 'senha-admin-123' } });
  cookie = `ivai_session=${login.cookies.find((c) => c.name === 'ivai_session')!.value}`;
});

after(async () => {
  await app.close();
  await db.end();
});

test('parsePlan aceita JSON puro, com cerca ```json e com texto em volta', () => {
  const json = '{"participants":[{"provider":"alfa","task":"t"}],"criteria":"c"}';
  assert.ok(parsePlan(json));
  assert.ok(parsePlan('```json\n' + json + '\n```'));
  assert.ok(parsePlan('Claro! Aqui está o plano:\n' + json + '\nBom trabalho.'));
  assert.equal(parsePlan('não sei fazer JSON'), null);
  assert.equal(parsePlan('{"participants":[]}'), null);
});

test('fluxo completo: diretor planeja, IAs executam, revisam umas às outras e o diretor consolida', async () => {
  reset();
  A.behavior.plan = plan({ participants: [{ provider: 'beta', task: 'Levantar a literatura' }, { provider: 'gama', task: 'Escrever o rascunho' }], criteria: 'Precisão' });
  const r = await collaborate({ prompt: 'Artigo sobre DDIV em cães', director: 'alfa' });

  assert.equal(r.request.status, 'completed');
  assert.equal(r.request.phase, 'done');
  assert.equal(r.request.final_output, 'RESPOSTA FINAL por alfa');
  assert.deepEqual(r.request.participants, ['beta', 'gama']);
  assert.equal(r.request.plan.source, 'director');

  const roles = r.responses.map((x) => `${x.role}:${x.provider}`).sort();
  assert.deepEqual(roles, ['contribution:beta', 'contribution:gama', 'final:alfa', 'plan:alfa', 'review:beta', 'review:gama'].sort());

  // Cada IA recebeu a tarefa específica que o diretor definiu
  assert.match(B.calls.find((c) => c.stage === 'EXECUÇÃO')!.input.prompt, /Levantar a literatura/);
  assert.match(C.calls.find((c) => c.stage === 'EXECUÇÃO')!.input.prompt, /Escrever o rascunho/);
  // Revisão cruzada: Beta revisa Gama (e não a si mesma)
  const betaReview = B.calls.find((c) => c.stage === 'REVISÃO')!.input.prompt;
  assert.match(betaReview, /Contribuição de IA Gama/);
  assert.doesNotMatch(betaReview, /Contribuição de IA Beta/);
  // Consolidação recebe contribuições e revisões
  const finalPrompt = A.calls.find((c) => c.stage === 'CONSOLIDAÇÃO')!.input.prompt;
  assert.match(finalPrompt, /Contribuição de gama/);
  assert.match(finalPrompt, /Revisão feita por IA Beta/);
  // O histórico devolve a tarefa de cada contribuição (o painel mostra isso)
  assert.equal(r.responses.find((x) => x.role === 'contribution' && x.provider === 'beta')!.task, 'Levantar a literatura');
  // A IA sem chave nunca é chamada
  assert.equal(OFF.calls.length, 0);
});

test('diretor ignora IA inexistente ou sem chave no plano', async () => {
  reset();
  A.behavior.plan = plan({ participants: [{ provider: 'off', task: 'x' }, { provider: 'naoexiste', task: 'y' }, { provider: 'beta', task: 'z' }] });
  const r = await collaborate({ prompt: 'pedido', director: 'alfa' });
  assert.equal(r.request.status, 'completed');
  assert.deepEqual(r.request.participants, ['beta']);
  // Uma contribuição só: não há revisão cruzada
  assert.equal(r.responses.filter((x) => x.role === 'review').length, 0);
});

test('participantes escolhidos pelo administrador entram todos, mesmo que o diretor esqueça algum', async () => {
  reset();
  A.behavior.plan = plan({ participants: [{ provider: 'alfa', task: 'Parte A' }] });
  const r = await collaborate({ prompt: 'pedido', director: 'alfa', participants: ['alfa', 'gama'] });
  assert.equal(r.request.status, 'completed');
  assert.deepEqual([...r.request.participants].sort(), ['alfa', 'gama']);
  assert.equal(B.calls.length, 0, 'Beta não foi escolhida e não deve ser chamada');
});

test('plano inválido do diretor: usa plano reserva com todas as IAs disponíveis', async () => {
  reset();
  A.behavior.plan = 'Desculpe, não consigo responder em JSON.';
  const r = await collaborate({ prompt: 'pedido', director: 'alfa' });
  assert.equal(r.request.status, 'completed');
  assert.equal(r.request.plan.source, 'fallback');
  assert.deepEqual([...r.request.participants].sort(), ['alfa', 'beta', 'gama']);
});

test('diretor falha no planejamento: plano reserva e o trabalho continua', async () => {
  reset();
  A.behavior.plan = 'fail';
  const r = await collaborate({ prompt: 'pedido', director: 'alfa' });
  assert.equal(r.request.status, 'completed');
  assert.equal(r.request.plan.source, 'fallback');
  assert.match(r.responses.find((x) => x.role === 'plan')!.error!, /HTTP 429/);
});

test('uma IA falha na execução: as outras seguem e a falha fica registrada', async () => {
  reset();
  A.behavior.plan = plan({ participants: [{ provider: 'alfa', task: 'a' }, { provider: 'beta', task: 'b' }, { provider: 'gama', task: 'c' }] });
  B.behavior.contribution = 'fail';
  const r = await collaborate({ prompt: 'pedido', director: 'alfa' });
  assert.equal(r.request.status, 'completed');
  const betaContribution = r.responses.find((x) => x.role === 'contribution' && x.provider === 'beta')!;
  assert.match(betaContribution.error!, /HTTP 503/);
  // Beta não revisa (falhou) e não é revisada
  assert.equal(r.responses.filter((x) => x.role === 'review').length, 2);
  assert.doesNotMatch(A.calls.find((c) => c.stage === 'REVISÃO')!.input.prompt, /Contribuição de IA Beta/);
});

test('diretor falha na consolidação: outra IA participante assume', async () => {
  reset();
  A.behavior.plan = plan({ participants: [{ provider: 'beta', task: 'b' }, { provider: 'gama', task: 'c' }] });
  A.behavior.final = 'fail';
  const r = await collaborate({ prompt: 'pedido', director: 'alfa' });
  assert.equal(r.request.status, 'completed');
  assert.equal(r.request.final_output, 'RESPOSTA FINAL por beta');
  const finals = r.responses.filter((x) => x.role === 'final');
  assert.equal(finals.length, 2);
  assert.ok(finals.some((f) => f.provider === 'alfa' && f.error));
});

test('todas falham na execução: solicitação termina como falha, com motivo claro', async () => {
  reset();
  A.behavior.plan = plan({ participants: [{ provider: 'beta', task: 'b' }] });
  B.behavior.contribution = 'fail';
  const r = await collaborate({ prompt: 'pedido', director: 'alfa' });
  assert.equal(r.request.status, 'failed');
  assert.match(r.request.error!, /Nenhuma IA conseguiu executar/);
});

test('validações: diretor sem chave, participante desconhecido', async () => {
  const offDirector = await app.inject({ method: 'POST', url: '/api/ai/collaborations', headers: { cookie }, payload: { prompt: 'x', director: 'off' } });
  assert.equal(offDirector.statusCode, 400);
  const unknown = await app.inject({ method: 'POST', url: '/api/ai/collaborations', headers: { cookie }, payload: { prompt: 'x', director: 'alfa', participants: ['zzz'] } });
  assert.equal(unknown.statusCode, 400);
});

test('início e fim da colaboração ficam na auditoria', async () => {
  const { rows } = await db.query(`SELECT action FROM audit_logs WHERE action LIKE 'ai.collaboration%'`);
  assert.ok(rows.some((r) => r.action === 'ai.collaboration_started'));
  assert.ok(rows.some((r) => r.action === 'ai.collaboration_finished'));
});
