import type { FastifyPluginAsync } from 'fastify';
import { z } from 'zod';
import type { AppDeps } from '../server.js';
import { audit } from '../lib/audit.js';
import { hasPermission } from '../lib/auth.js';
import { PipelineRunner } from '../ai/pipeline.js';
import { TEMPLATES, getTemplate, splitFinalOutput } from '../articles/templates.js';
import { slugify } from './content.js';

const runBody = z.object({
  templateId: z.string().min(1),
  inputs: z.record(z.string(), z.string()),
  assignment: z.record(z.string(), z.string()).default({}),
});

export const articleRoutes = (deps: AppDeps): FastifyPluginAsync => async (app) => {
  const { db, providers } = deps;
  const runner = deps.pipelines ?? new PipelineRunner(db, providers);

  const guard = {
    preHandler: async (req: Parameters<typeof app.authenticate>[0], reply: Parameters<typeof app.authenticate>[1]) => {
      await app.authenticate(req, reply);
      if (reply.sent) return;
      const me = req.currentUser!;
      if (!hasPermission(me, 'ai.use') || !hasPermission(me, 'content.edit')) {
        return reply.code(403).send({ error: 'Para gerar artigos é preciso poder usar as IAs e criar conteúdos.' });
      }
    },
  };

  app.get('/templates', guard, async () => ({
    templates: TEMPLATES.map((t) => ({
      id: t.id, name: t.name, description: t.description, fields: t.fields,
      steps: t.steps.map((s) => ({ key: s.key, label: s.label })), defaults: t.defaults,
    })),
  }));

  app.post('/runs', guard, async (req, reply) => {
    const body = runBody.parse(req.body);
    const template = getTemplate(body.templateId);
    if (!template) return reply.code(404).send({ error: 'Roteiro não encontrado.' });

    // Valida os campos conforme o roteiro (o que não pertence ao roteiro é descartado).
    const inputs: Record<string, string> = {};
    for (const f of template.fields) {
      const v = (body.inputs[f.key] ?? '').trim();
      if (f.required && !v) return reply.code(400).send({ error: `Preencha o campo "${f.label}".` });
      if (f.maxLength && v.length > f.maxLength) return reply.code(400).send({ error: `O campo "${f.label}" passou de ${f.maxLength} caracteres.` });
      if (f.kind === 'select' && v && !f.options?.some((o) => o.value === v)) return reply.code(400).send({ error: `Opção inválida em "${f.label}".` });
      if (v) inputs[f.key] = v;
    }

    // IA de cada etapa: a escolhida, senão a sugerida pelo roteiro, senão a primeira configurada.
    const configured = [...providers.values()].filter((p) => p.isConfigured());
    if (configured.length === 0) return reply.code(400).send({ error: 'Nenhuma IA está configurada.' });
    const assignment: Record<string, string> = {};
    for (const s of template.steps) {
      const wanted = body.assignment[s.key];
      if (wanted && !providers.get(wanted)?.isConfigured()) {
        return reply.code(400).send({ error: `A IA escolhida para "${s.label}" não está configurada.` });
      }
      const fallback = providers.get(template.defaults[s.key] ?? '')?.isConfigured() ? template.defaults[s.key]! : configured[0]!.id;
      assignment[s.key] = wanted || fallback;
    }

    const me = req.currentUser!;
    const title = `${template.name}: ${inputs[template.titleField] ?? ''}`.slice(0, 200);
    const summary = template.fields.filter((f) => inputs[f.key]).map((f) => `${f.label}: ${inputs[f.key]}`).join('\n\n');
    const plan = { steps: template.steps.map((s) => ({ key: s.key, label: s.label, provider: assignment[s.key] })) };
    const { rows } = await db.query<{ id: string }>(
      `INSERT INTO ai_requests (user_id, mode, title, prompt, status, phase, template, inputs, plan, participants)
       VALUES ($1, 'pipeline', $2, $3, 'running', $4, $5, $6, $7, $8) RETURNING id`,
      [me.id, title, summary, template.steps[0]!.key, template.id, JSON.stringify(inputs), JSON.stringify(plan), [...new Set(Object.values(assignment))]],
    );
    const requestId = rows[0]!.id;
    await audit(db, { userId: me.id, action: 'ai.pipeline_started', entity: 'ai_request', entityId: requestId, ip: req.ip, details: { template: template.id, assignment } });

    runner.start({
      requestId, userId: me.id, inputs, steps: template.steps, assignment,
      onComplete: async (finalText) => {
        const { body: articleBody, verification } = splitFinalOutput(finalText);
        const heading = /^\s*#\s+(.+)$/m.exec(articleBody)?.[1]?.trim();
        const itemTitle = (heading || inputs[template.titleField] || template.name).slice(0, 300);
        const notes = verification || 'A IA não separou a lista de pontos a verificar. Revise todo o texto, em especial as marcações [FONTE NECESSÁRIA] e [CONFERIR DOSE].';
        const created = await db.query<{ id: string; version: number }>(
          `INSERT INTO content_items (type, title, slug, body, verification_notes, source_request_id, created_by, updated_by)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $7) RETURNING id, version`,
          [template.contentType, itemTitle, slugify(itemTitle), articleBody, notes, requestId, me.id],
        );
        const item = created.rows[0]!;
        await db.query(
          `INSERT INTO content_revisions (item_id, version, snapshot, edited_by) VALUES ($1, $2, $3, $4)`,
          [item.id, item.version, JSON.stringify({ type: template.contentType, title: itemTitle, slug: slugify(itemTitle), body: articleBody, excerpt: '', seo_title: '', seo_description: '', focus_keyword: '' }), me.id],
        );
        await audit(db, { userId: me.id, action: 'content.created', entity: 'content', entityId: item.id, details: { title: itemTitle, fromAiRequest: requestId, template: template.id } });
      },
    });
    return reply.code(202).send({ id: requestId });
  });

  app.get('/runs', guard, async (req) => {
    const me = req.currentUser!;
    const all = hasPermission(me, 'history.view');
    const { rows } = await db.query(
      `SELECT r.id, r.title, r.template, r.status, r.phase, r.error, r.created_at, r.finished_at, u.name AS user_name,
              (SELECT c.id FROM content_items c WHERE c.source_request_id = r.id ORDER BY c.created_at LIMIT 1) AS content_id
         FROM ai_requests r LEFT JOIN users u ON u.id = r.user_id
        WHERE r.mode = 'pipeline' ${all ? '' : 'AND r.user_id = $1'}
        ORDER BY r.created_at DESC LIMIT 30`,
      all ? [] : [me.id],
    );
    return { runs: rows };
  });
};
