import { useCallback, useEffect, useMemo, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { api } from '../lib/api';
import { useAuth } from '../lib/auth';
import { fmtDateTime, fmtNumber } from '../lib/format';
import { renderMarkdown } from '../lib/content';

type Modality = 'avatar' | 'whiteboard' | 'ilustrada' | 'hibrida';
type LessonStatus = 'rascunho' | 'produzindo' | 'aguardando_aprovacao' | 'roteiro_aprovado' | 'falhou';
interface ProviderOpt { id: string; label: string; configured: boolean; canResearch: boolean }
interface Options {
  steps: { step: number; name: string; active: boolean }[]; aiSteps: string[]; defaultChoices: Record<string, string>;
  modalities: Modality[]; durations: number[]; providers: ProviderOpt[];
  teachers: { id: string; name: string; specialty: string }[]; catalog: { id: string; title: string; kind: string }[];
}
interface Segment { fala: string; visual: { tipo: string; descricao: string; texto_tela: string; formula: string }; fontes: string[] }
interface Script { titulo: string; capitulos: { titulo: string; trechos: Segment[] }[]; exercicios: { pergunta: string; alternativas: string[]; resposta: string; explicacao: string }[] }
interface Checks {
  pendingMarkers: number; markersBySegment: { segment: string; count: number }[];
  calculations: { segment: string; expression: string; status: string; detail: string }[];
  unknownSources: { segment: string; code: string }[]; segmentsWithoutSource: number; words: number; estimatedMinutes: number;
  targetMinutes: number; durationOk: boolean; blocking: string[];
}
interface LessonDetail {
  lesson: { id: string; topic: string; course_name: string; discipline: string; objectives: string; duration_min: number; modality: Modality; status: LessonStatus; error: string | null; teacher_name: string | null; ai_choices: Record<string, string>; created_at: string; references_text: string; video_path?: string | null; subtitles_path?: string | null; video_duration_ms?: number | null; heygen_video_id?: string | null; heygen_video_status?: string | null; heygen_video_url?: string | null; heygen_video_failure?: string | null; heygen_video_duration_seconds?: number | null; heygen_video_file_path?: string | null; hybrid_video_path?: string | null; video_approved_at?: string | null; video_approval_note?: string };
  running: boolean;
  steps: { step: number; name: string; active: boolean; status: string; provider: string | null; error: string | null; startedAt: string | null; finishedAt: string | null }[];
  research: { text: string; sources: { id: string; url: string; title: string }[] } | null;
  plan: { titulo: string; objetivos: string[]; capitulos: { titulo: string; minutos: number; pontos: string[] }[] } | null;
  review: { scriptVersion: number; resumo: string; problemas: { trecho: string; gravidade: 'alta' | 'media' | 'baixa'; tipo: string; descricao: string; sugestao: string }[] } | null;
  scripts: { id: string; version: number; origin: 'ia' | 'edicao'; created_at: string; approved_at: string | null; created_by_name: string | null; approved_by_name: string | null; approval_note: string }[];
  script: { id: string; version: number; content: Script; checks: Checks; approved_at: string | null } | null;
  cost: { aiUsd: number; externalUsd: number; unpriced: boolean; external?: { provider:string; service:string; amount_usd:number; reference:string }[] };
}

type Problem = NonNullable<LessonDetail['review']>['problemas'][number];

export const MODALITY: Record<Modality, string> = { avatar: 'A · Professor avatar', whiteboard: 'B · Quadro branco', ilustrada: 'C · Aula ilustrada', hibrida: 'D · Aula híbrida' };
const STATUS: Record<LessonStatus, { label: string; cls: string }> = {
  rascunho: { label: 'Rascunho', cls: 'neutral' }, produzindo: { label: 'Produzindo…', cls: 'warn' }, aguardando_aprovacao: { label: 'Aguardando o professor', cls: 'warn' },
  roteiro_aprovado: { label: 'Roteiro aprovado', cls: 'good' }, falhou: { label: 'Parou com erro', cls: 'bad' },
};
const STEP_STATUS: Record<string, { label: string; cls: string }> = {
  concluida: { label: 'Concluída', cls: 'good' }, executando: { label: 'Executando…', cls: 'warn' }, aguardando: { label: 'Aguardando você', cls: 'warn' },
  falhou: { label: 'Falhou', cls: 'bad' }, pendente: { label: 'A fazer', cls: 'neutral' }, em_construcao: { label: 'Próximas semanas', cls: 'neutral' },
  nao_se_aplica: { label: 'Não se aplica', cls: 'neutral' },
};
const AI_STEP: Record<string, string> = { pesquisa: 'Pesquisa', plano: 'Plano de aula', roteiro: 'Roteiro', revisao: 'Revisão técnica' };
const VISUAL: Record<string, string> = { slide: 'Slide', imagem: 'Imagem', quadro: 'Quadro branco', formula: 'Fórmula', esquema: 'Esquema', avatar: 'Professor (avatar)' };
const GRAV: Record<string, string> = { alta: 'bad', media: 'warn', baixa: 'neutral' };
const CALC: Record<string, { label: string; cls: string }> = { ok: { label: 'Conferida', cls: 'good' }, erro_conta: { label: 'Conta errada', cls: 'bad' }, erro_unidade: { label: 'Unidade errada', cls: 'bad' }, nao_conferivel: { label: 'Conferir unidade', cls: 'warn' } };
const segId = (c: number, t: number) => `c${c + 1}t${t + 1}`;

function useOptions() {
  const [o, setO] = useState<Options | null>(null);
  useEffect(() => { api<Options>('/studio/options').then(setO).catch(() => {}); }, []);
  return o;
}

function AiChoiceFields({ o, value, onChange }: { o: Options; value: Record<string, string>; onChange: (v: Record<string, string>) => void }) {
  return (
    <div className="grid grid-4">
      {o.aiSteps.map((s) => (
        <label key={s} className="small">{AI_STEP[s] ?? s}
          <select value={value[s] ?? o.defaultChoices[s]} onChange={(e) => onChange({ ...value, [s]: e.target.value })}>
            {o.providers.map((p) => <option key={p.id} value={p.id} disabled={!p.configured || (s === 'pesquisa' && !p.canResearch)}>{p.label}{!p.configured ? ' (sem chave)' : ''}</option>)}
          </select>
        </label>
      ))}
    </div>
  );
}

// ------------------------------------------------------------ Central de produção
export function StudioPage() {
  const o = useOptions();
  const navigate = useNavigate();
  const [lessons, setLessons] = useState<{ id: string; topic: string; course_name: string; modality: Modality; duration_min: number; status: LessonStatus; teacher_name: string | null; last_step: number | null; created_at: string }[] | null>(null);
  const [f, setF] = useState({ topic: '', course_name: '', catalog_item_id: '', discipline: '', teacher_id: '', objectives: '', duration: '10', custom: '', modality: 'ilustrada' as Modality, references_text: '', materials_text: '' });
  const [choices, setChoices] = useState<Record<string, string>>({});
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => { api<{ lessons: typeof lessons }>('/studio/lessons').then((r) => setLessons(r.lessons)).catch((e) => setError(e.message)); }, []);
  const field = (k: keyof typeof f) => ({ value: f[k], onChange: (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement>) => setF({ ...f, [k]: e.target.value }) });

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true); setError(null);
    try {
      const duration = f.duration === 'outra' ? Number(f.custom) : Number(f.duration);
      const r = await api<{ lesson: { id: string } }>('/studio/lessons', {
        method: 'POST',
        body: {
          topic: f.topic, course_name: f.course_name, catalog_item_id: f.catalog_item_id || null, discipline: f.discipline, teacher_id: f.teacher_id || null,
          objectives: f.objectives, duration_min: duration, modality: f.modality, references_text: f.references_text, materials_text: f.materials_text, ai_choices: choices,
        },
      });
      navigate(`/studio/aulas/${r.lesson.id}`);
    } catch (err) { setError((err as Error).message); } finally { setBusy(false); }
  };

  return (
    <div className="stack">
      <div className="page-head">
        <div>
          <h1>AI Studio — Central de produção</h1>
          <p>Informe o tema e o sistema pesquisa, planeja, escreve e revisa o roteiro da videoaula. Nada segue para vídeo sem a aprovação do professor. O fluxo já contempla roteiro aprovado, cenas, narração, slides e montagem local. A geração do professor-avatar usa HeyGen e exige autorização vigente e confirmação antes de consumir créditos.</p>
        </div>
        <div className="row"><Link className="btn" to="/studio/professores">Professores</Link><Link className="btn" to="/studio/biblioteca">Biblioteca</Link></div>
      </div>
      {error && <div className="alert error">{error}</div>}

      {o && (
        <form className="card stack" onSubmit={submit}>
          <h2 style={{ margin: 0 }}>Nova videoaula</h2>
          <label>Tema da aula *<input required minLength={5} placeholder="ex.: Fluidoterapia de manutenção em cães: cálculo passo a passo" {...field('topic')} /></label>
          <div className="grid grid-3">
            <label>Curso do catálogo
              <select {...field('catalog_item_id')}><option value="">— não ligado —</option>{o.catalog.map((c) => <option key={c.id} value={c.id}>{c.title}</option>)}</select>
            </label>
            <label>Nome do curso (se não estiver no catálogo)<input {...field('course_name')} /></label>
            <label>Disciplina<input {...field('discipline')} /></label>
            <label>Professor
              <select {...field('teacher_id')}><option value="">— sem professor —</option>{o.teachers.map((t) => <option key={t.id} value={t.id}>{t.name}{t.specialty ? ` (${t.specialty})` : ''}</option>)}</select>
            </label>
            <label>Duração
              <select {...field('duration')}>{o.durations.map((d) => <option key={d} value={d}>{d} minutos</option>)}<option value="outra">Outra…</option></select>
            </label>
            {f.duration === 'outra' && <label>Minutos<input type="number" min={1} max={90} required {...field('custom')} /></label>}
            <label>Modalidade
              <select {...field('modality')}>{o.modalities.map((m) => <option key={m} value={m}>{MODALITY[m]}</option>)}</select>
            </label>
          </div>
          <label>Objetivos de aprendizagem<textarea rows={2} placeholder="O que o aluno deve saber fazer ao final" {...field('objectives')} /></label>
          <label>Referências bibliográficas (uma por linha; viram R1, R2…)<textarea rows={3} placeholder="ex.: DiBartola SP. Fluid, Electrolyte, and Acid-Base Disorders in Small Animal Practice. 5ª ed." {...field('references_text')} /></label>
          <label>Material complementar (cole trechos do seu livro, notas ou slides; vira M1)<textarea rows={4} {...field('materials_text')} /></label>
          <details>
            <summary className="small"><strong>IA de cada etapa</strong> (sugestão já preenchida)</summary>
            <p className="small text-2">Sugestão: Claude pesquisa e revisa; ChatGPT organiza o plano e escreve o roteiro. A pesquisa precisa de uma IA com busca na internet.</p>
            <AiChoiceFields o={o} value={choices} onChange={setChoices} />
          </details>
          <div className="row"><button type="submit" className="primary" disabled={busy}>{busy ? 'Iniciando…' : 'GERAR VIDEOAULA'}</button></div>
        </form>
      )}

      <div className="card table-wrap">
        <h2>Aulas</h2>
        <table>
          <thead><tr><th>Tema</th><th>Professor</th><th>Modalidade</th><th className="num">Duração</th><th>Situação</th><th>Criada</th></tr></thead>
          <tbody>
            {!lessons && <tr><td colSpan={6} className="empty">Carregando…</td></tr>}
            {lessons?.length === 0 && <tr><td colSpan={6} className="empty">Nenhuma aula ainda.</td></tr>}
            {lessons?.map((l) => (
              <tr key={l.id}>
                <td><Link to={`/studio/aulas/${l.id}`}>{l.topic}</Link>{l.course_name && <div className="small text-2">{l.course_name}</div>}</td>
                <td className="small">{l.teacher_name ?? '—'}</td>
                <td className="small">{MODALITY[l.modality]}</td>
                <td className="num">{l.duration_min} min</td>
                <td><span className={`badge ${STATUS[l.status].cls}`}>{STATUS[l.status].label}</span>{l.last_step ? <div className="small text-2">etapa {l.last_step} de 15</div> : null}</td>
                <td className="small text-2">{fmtDateTime(l.created_at)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

// ------------------------------------------------------------ Aula
export function StudioLessonPage() {
  const { id } = useParams();
  const { can } = useAuth();
  const o = useOptions();
  const [d, setD] = useState<LessonDetail | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [msg, setMsg] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [draft, setDraft] = useState<Script | null>(null);
  const [note, setNote] = useState('');
  const [choices, setChoices] = useState<Record<string, string>>({});
  const [redoFrom, setRedoFrom] = useState(4);
  const [ttsVoice, setTtsVoice] = useState('Kore');
  const [videoReady, setVideoReady] = useState(false);
  const [scenes, setScenes] = useState<{ id: string; sequence: number; narration_text: string; visual_type: string; visual_description: string; screen_text: string; formula: string; formula_text?: string; estimated_seconds: number; status: string; audio_path: string | null; audio_duration_ms: number | null; audio_cost_usd: number | null; visual_path: string | null; whiteboard_asset_id?: string | null }[]>([]);
  const [whiteboardAssets, setWhiteboardAssets] = useState<{id:string;title:string;category:string}[]>([]);

  const load = useCallback(() => api<LessonDetail>(`/studio/lessons/${id}`).then((r) => { setD(r); setError(null); }).catch((e) => setError(e.message)), [id]);
  useEffect(() => { load(); }, [load]);
  const loadScenes = useCallback(() => api<{ scenes: typeof scenes }>(`/studio/lessons/${id}/scenes`).then((r) => setScenes(r.scenes)).catch(() => {}), [id]);
  useEffect(() => { if (d?.lesson.status === 'roteiro_aprovado') { loadScenes(); if (d.lesson.modality === 'whiteboard') api<{assets:typeof whiteboardAssets}>('/studio/whiteboard/assets?status=approved').then((r)=>setWhiteboardAssets(r.assets)).catch(()=>{}); } }, [d?.lesson.status, d?.lesson.modality, loadScenes]);
  const active = d && (d.running || d.lesson.status === 'produzindo');
  useEffect(() => { if (!active) return; const t = setInterval(load, 4000); return () => clearInterval(t); }, [active, load]);
  useEffect(() => { if (d) setChoices(d.lesson.ai_choices); }, [d?.lesson.ai_choices]); // eslint-disable-line react-hooks/exhaustive-deps

  const run = async (fn: () => Promise<string | void>) => {
    setBusy(true); setError(null); setMsg(null);
    try { const m = await fn(); if (m) setMsg(m); await load(); } catch (e) { setError((e as Error).message); } finally { setBusy(false); }
  };
  const issuesBySeg = useMemo(() => {
    const m = new Map<string, Problem[]>();
    for (const p of d?.review?.problemas ?? []) m.set(p.trecho, [...(m.get(p.trecho) ?? []), p]);
    return m;
  }, [d?.review]);

  if (!d) return error ? <div className="alert error">{error}</div> : <p className="muted">Carregando…</p>;
  const l = d.lesson;
  const editable = l.status === 'aguardando_aprovacao' && can('studio.produce');
  const script = draft ?? d.script?.content ?? null;
  const checks = d.script?.checks;
  const upd = (fn: (s: Script) => void) => { const s = structuredClone(script!); fn(s); setDraft(s); };

  const saveVersion = () => run(async () => {
    await api(`/studio/lessons/${l.id}/scripts`, { method: 'POST', body: { baseVersion: d.script!.version, content: draft } });
    setDraft(null);
    return 'Nova versão salva e conferida.';
  });
  const generateScenes = () => run(async () => {
    const result = await api<{ count: number; estimatedSeconds: number }>(`/studio/lessons/${l.id}/scenes/generate`, { method: 'POST' });
    await loadScenes();
    return `${result.count} cenas estruturadas (${Math.ceil(result.estimatedSeconds / 60)} min estimados).`;
  });
  const generateAudio = (force = false) => run(async () => {
    if (force && !window.confirm('Refazer a narração de TODAS as cenas? A narração já feita será substituída e cobrada de novo.')) return;
    const result = await api<{ generated: { sceneId: string }[]; failures: { error: string }[]; totalCostUsd: number; complete: boolean }>(`/studio/lessons/${l.id}/audio/generate`, { method: 'POST', body: { voice: ttsVoice, force } });
    await loadScenes();
    if (result.failures.length) throw new Error(`Narração interrompida: ${result.failures[0]?.error ?? 'falha desconhecida'}. As cenas já narradas foram guardadas; clique de novo para continuar das que faltam.`);
    if (!result.generated.length) return 'Todas as cenas já têm narração.';
    return `${result.generated.length} cena(s) narrada(s). Custo estimado: US$ ${result.totalCostUsd.toFixed(4)}.${result.complete ? '' : ' Ainda faltam cenas.'}`;
  });
  const generateVisuals = () => run(async () => {
    const result = await api<{ count: number; format: string; resolution: string }>(`/studio/lessons/${l.id}/visuals/generate`, { method: 'POST' });
    await loadScenes();
    return `${result.count} slides gerados em ${result.format} (${result.resolution}).`;
  });
  const generateAvatar = () => run(async () => {
    if (!window.confirm('Enviar o roteiro aprovado ao HeyGen para gerar o vídeo do professor? Esta operação pode consumir créditos da sua conta HeyGen.')) return;
    const result = await api<{ videoId: string; status: string }>(`/studio/lessons/${l.id}/avatar/generate`, { method: 'POST' });
    return `Geração enviada ao HeyGen. ID: ${result.videoId}. Status: ${result.status}.`;
  });
  const refreshAvatar = () => run(async () => {
    const result = await api<{ status: string; videoUrl: string | null; failureMessage: string | null; duration: number | null }>(`/studio/lessons/${l.id}/avatar/status`);
    if (result.status === 'failed') throw new Error(result.failureMessage ?? 'O HeyGen informou falha na geração.');
    return `Status do avatar: ${result.status}${result.duration ? ` · ${Math.round(result.duration)} segundos` : ''}.`;
  });
  const downloadAvatar = () => run(async () => {
    const result = await api<{ downloaded: boolean; bytes: number }>(`/studio/lessons/${l.id}/avatar/download`, { method: 'POST' });
    return `Vídeo do professor salvo neste computador (${(result.bytes / 1024 / 1024).toFixed(1)} MB).${l.modality === 'avatar' ? ' Revise o vídeo abaixo antes de aprovar.' : ''}`;
  });
  const renderHybrid = () => run(async () => {
    const result = await api<{ sceneCount: number; durationMs: number; resolution: string; layout: string }>(`/studio/lessons/${l.id}/video/hybrid-render`, { method: 'POST' });
    return `Vídeo híbrido montado: ${result.sceneCount} cenas, layout ${result.layout}, ${result.resolution}. Revise antes de aprovar.`;
  });

  const assignWhiteboardAsset = (sceneId: string, assetId: string) => run(async () => {
    await api(`/studio/lessons/${l.id}/scenes/${sceneId}/whiteboard-asset`, { method:'PUT', body:{ assetId: assetId || null } });
    await loadScenes();
    return 'Desenho aprovado associado à cena.';
  });
  const renderWhiteboard = () => run(async () => {
    const result = await api<{sceneCount:number;durationMs:number;resolution:string;animation:string}>(`/studio/lessons/${l.id}/video/whiteboard-render`, { method:'POST' });
    setVideoReady(true);
    return `Quadro branco renderizado: ${result.sceneCount} cenas · animação ${result.animation} · ${result.resolution}. Revise antes de aprovar.`;
  });

  const renderVideo = () => run(async () => {
    const result = await api<{ sceneCount: number; durationMs: number; resolution: string }>(`/studio/lessons/${l.id}/video/render`, { method: 'POST' });
    setVideoReady(true);
    return `Vídeo montado: ${result.sceneCount} cenas, ${Math.round(result.durationMs / 60000)} min, ${result.resolution}. Revise antes de publicar.`;
  });

  const approveVideo = () => run(async () => {
    if (!window.confirm('Confirmar que o vídeo foi revisado pelo responsável e pode entrar na biblioteca?')) return;
    const result = await api<{ version: number }>(`/studio/lessons/${l.id}/video/approve`, { method: 'POST', body: { note } });
    return `Vídeo aprovado e arquivado na biblioteca como versão ${result.version}.`;
  });

  const approve = () => run(async () => {
    await api(`/studio/lessons/${l.id}/approve`, { method: 'POST', body: { version: d.script!.version, note } });
    return 'Roteiro aprovado. A versão foi congelada.';
  });
  const resume = () => run(async () => {
    await api(`/studio/lessons/${l.id}`, { method: 'PATCH', body: { ai_choices: choices } });
    await api(`/studio/lessons/${l.id}/start`, { method: 'POST' });
  });
  const redo = () => run(async () => {
    if (!window.confirm(`Refazer a partir da etapa ${redoFrom}? As versões anteriores do roteiro continuam guardadas.`)) return;
    await api(`/studio/lessons/${l.id}`, { method: 'PATCH', body: { ai_choices: choices } });
    await api(`/studio/lessons/${l.id}/redo`, { method: 'POST', body: { fromStep: redoFrom } });
  });

  return (
    <div className="stack">
      <div className="page-head">
        <div>
          <p className="small" style={{ margin: 0 }}><Link to="/studio">← Central de produção</Link></p>
          <h1>{l.topic}</h1>
          <div className="row small text-2">
            <span className={`badge ${STATUS[l.status].cls}`}>{STATUS[l.status].label}</span>
            <span>{MODALITY[l.modality]}</span><span>{l.duration_min} min</span>
            {l.teacher_name && <span>Prof. {l.teacher_name}</span>}
            <span>IA: {d.cost.unpriced ? 'preços pendentes em Relatórios' : `US$ ${fmtNumber(d.cost.aiUsd)}`}</span>
            {d.cost.externalUsd > 0 && <span>Serviços externos: US$ {fmtNumber(d.cost.externalUsd)}</span>}
          </div>
        </div>
      </div>
      {error && <div className="alert error">{error}</div>}
      {msg && <div className="alert success small">{msg}</div>}
      {l.status === 'falhou' && l.error && <div className="alert error">{l.error}</div>}

      <div className="card">
        <h2>Etapas</h2>
        <ol className="studio-steps">
          {d.steps.map((s) => (
            <li key={s.step} className={s.active ? '' : 'muted'}>
              <span className="studio-step-n">{s.step}</span>
              <span>{s.name}{s.provider ? <span className="small text-2"> · {o?.providers.find((p) => p.id === s.provider)?.label ?? s.provider}</span> : null}</span>
              <span className={`badge ${STEP_STATUS[s.status]?.cls ?? 'neutral'}`}>{STEP_STATUS[s.status]?.label ?? s.status}</span>
              {s.error && <div className="small" style={{ gridColumn: '2 / -1', color: 'var(--critical)' }}>{s.error}</div>}
            </li>
          ))}
        </ol>
        {o && can('studio.produce') && !active && l.status !== 'roteiro_aprovado' && (
          <div className="stack" style={{ marginTop: 12 }}>
            <AiChoiceFields o={o} value={choices} onChange={setChoices} />
            <div className="row">
              {(l.status === 'falhou' || l.status === 'rascunho') && <button type="button" className="primary" onClick={resume} disabled={busy}>Continuar produção</button>}
              {l.status !== 'rascunho' && (
                <>
                  <select value={redoFrom} onChange={(e) => setRedoFrom(Number(e.target.value))} style={{ width: 'auto' }} aria-label="Refazer a partir de">
                    <option value={2}>Refazer desde a pesquisa</option><option value={3}>Refazer desde o plano</option>
                    <option value={4}>Refazer o roteiro</option><option value={5}>Refazer só a revisão</option>
                  </select>
                  <button type="button" onClick={redo} disabled={busy}>Refazer</button>
                </>
              )}
            </div>
          </div>
        )}
      </div>

      {l.status === 'roteiro_aprovado' && can('studio.produce') && ['avatar', 'hibrida'].includes(l.modality) && (
        <section className="card stack">
          <div className="row" style={{ justifyContent: 'space-between' }}>
            <div><h2 style={{ marginBottom: 4 }}>Etapa 10 · Professor-avatar (HeyGen)</h2><p className="small text-2">Gera um vídeo contínuo com o avatar e a voz cadastrados para o professor. Exige autorização vigente de imagem e voz.</p></div>
            {(!l.heygen_video_id || l.heygen_video_status === 'failed') && <button type="button" className="primary" onClick={generateAvatar} disabled={busy}>{l.heygen_video_id ? 'Tentar nova geração' : 'Gerar vídeo do professor'}</button>}
            {l.heygen_video_id && <button type="button" onClick={refreshAvatar} disabled={busy}>Atualizar status</button>}
          </div>
          {l.heygen_video_id && <div className="stack small">
            <div>Status: <span className={`badge ${l.heygen_video_status === 'completed' ? 'good' : l.heygen_video_status === 'failed' ? 'bad' : 'warn'}`}>{l.heygen_video_status ?? 'enviado'}</span> · ID {l.heygen_video_id}</div>
            {l.heygen_video_failure && <div className="alert error">{l.heygen_video_failure}</div>}
            {l.heygen_video_url && <a href={l.heygen_video_url} target="_blank" rel="noreferrer">Abrir prévia do vídeo no HeyGen</a>}
            <a href={`https://app.heygen.com/videos/${encodeURIComponent(l.heygen_video_id)}`} target="_blank" rel="noreferrer">Abrir no painel HeyGen</a>
            {l.modality === 'avatar' && l.video_path && <div className="card stack"><strong>Vídeo do professor — revisão obrigatória</strong><video controls preload="metadata" src={`/api/studio/lessons/${l.id}/video`} style={{ width: '100%', maxWidth: 900 }} />{can('studio.approve') && !l.video_approved_at && <button type="button" className="primary" onClick={approveVideo} disabled={busy}>Aprovar vídeo e enviar à biblioteca</button>}{l.video_approved_at && <span className="badge good">Aprovado em {fmtDateTime(l.video_approved_at)}</span>}</div>}
            {['avatar', 'hibrida'].includes(l.modality) && l.heygen_video_status === 'completed' && <button type="button" onClick={downloadAvatar} disabled={busy}>{l.heygen_video_file_path ? 'Baixar novamente o vídeo do professor' : 'Salvar vídeo do professor neste computador'}</button>}
          </div>}
        </section>
      )}

      {l.status === 'roteiro_aprovado' && can('studio.produce') && (
        <section className="card stack">
          <div className="row" style={{ justifyContent: 'space-between' }}>
            <div><h2 style={{ marginBottom: 4 }}>Etapa 7 · Cenas da aula</h2><p className="small text-2">Cenas criadas a partir da versão aprovada, sem modificar o roteiro original.</p></div>
            <button type="button" className="primary" onClick={generateScenes} disabled={busy}>{scenes.length ? 'Conferir / completar cenas' : 'Gerar cenas'}</button>
          </div>
          {scenes.length > 0 && <div className="stack">
            <p className="small">{scenes.length} cenas · {Math.ceil(scenes.reduce((n, x) => n + x.estimated_seconds, 0) / 60)} min estimados</p>
            {['ilustrada', 'whiteboard'].includes(l.modality) && <div className="row" style={{ flexWrap: 'wrap' }}>
              <label className="small">Voz Gemini <input value={ttsVoice} onChange={(e) => setTtsVoice(e.target.value)} maxLength={80} style={{ width: 130, marginLeft: 8 }} /></label>
              <button type="button" className="primary" onClick={() => generateAudio(false)} disabled={busy || scenes.every((x) => x.audio_path)}>{scenes.some((x) => x.audio_path) ? `Narrar as cenas que faltam (${scenes.filter((x) => !x.audio_path).length})` : 'Gerar narração das cenas'}</button>
              {scenes.some((x) => x.audio_path) && <button type="button" onClick={() => generateAudio(true)} disabled={busy}>Refazer toda a narração</button>}
            </div>}
            {l.modality === 'hibrida' && <p className="small text-2" style={{ margin: 0 }}>Na aula híbrida a voz é a do professor no HeyGen: não há narração separada. Cada slide fica na tela pelo tempo proporcional ao seu trecho.</p>}
            {['ilustrada', 'hibrida'].includes(l.modality) && <div className="row"><button type="button" onClick={generateVisuals} disabled={busy}>Gerar slides ilustrados (SVG)</button><span className="small text-2">1920 × 1080 · sem custo de geração por IA</span></div>}
            {l.modality === 'whiteboard' && <div className="alert info">Associe um desenho vetorial aprovado a cada cena. A animação revela progressivamente o desenho durante os primeiros 2 segundos e mantém o quadro visível enquanto a narração continua. Usa o suporte SVG do FFmpeg; não exige uma biblioteca adicional.</div>}
            {l.modality === 'whiteboard' && <div className="row"><button type="button" className="primary" onClick={renderWhiteboard} disabled={busy || !scenes.length || scenes.some((x)=>!x.audio_path || !x.whiteboard_asset_id)}>Renderizar quadro branco MP4</button><span className="small text-2">Animação vetorial · narração sincronizada · Full HD</span></div>}
            {l.modality === 'ilustrada' && <div className="row"><button type="button" className="primary" onClick={renderVideo} disabled={busy || !scenes.length || scenes.some((x) => !x.audio_path || !x.visual_path)}>Montar videoaula MP4</button><span className="small text-2">Sincroniza pelo áudio real · H.264 · Full HD</span></div>}
            {l.modality === 'hibrida' && <div className="row"><button type="button" className="primary" onClick={renderHybrid} disabled={busy || !l.heygen_video_file_path || !scenes.length || scenes.some((x) => !x.visual_path)}>Compor vídeo híbrido 40/60</button><span className="small text-2">Professor à esquerda · slides à direita · 1080p</span></div>}
            {l.modality === 'hibrida' && l.hybrid_video_path && <div className="card stack"><strong>Vídeo híbrido gerado — revisão obrigatória</strong><video controls preload="metadata" src={`/api/studio/lessons/${l.id}/video/hybrid`} style={{ width: '100%', maxWidth: 900 }} />{can('studio.approve') && <button type="button" className="primary" onClick={approveVideo} disabled={busy}>Aprovar vídeo e enviar à biblioteca</button>}</div>}
            {(videoReady || l.video_path) && <div className="card stack"><strong>Vídeo gerado — revisão obrigatória</strong><video controls preload="metadata" src={`/api/studio/lessons/${l.id}/video`} style={{ width: '100%', maxWidth: 900 }} />{(videoReady || l.subtitles_path) && <a href={`/api/studio/lessons/${l.id}/subtitles`} target="_blank" rel="noreferrer">Abrir legendas SRT</a>}{can('studio.approve') && <button type="button" className="primary" onClick={approveVideo} disabled={busy}>Aprovar vídeo e enviar à biblioteca</button>}</div>}
            {l.video_approved_at && <p className="badge good">Vídeo aprovado em {fmtDateTime(l.video_approved_at)} e arquivado na biblioteca.</p>}
            {scenes.map((scene) => <article className="card" key={scene.id}>
              <div className="row"><strong>Cena {scene.sequence}</strong><span className="badge neutral">{VISUAL[scene.visual_type] ?? scene.visual_type}</span><span className="small text-2">{scene.estimated_seconds}s</span></div>
              <p>{scene.narration_text}</p>
              {scene.screen_text && <p className="small"><strong>Na tela:</strong> {scene.screen_text}</p>}
              {scene.visual_description && <p className="small"><strong>Visual:</strong> {scene.visual_description}</p>}
              {scene.formula && <p className="small"><strong>Fórmula:</strong> {scene.formula_text || scene.formula}</p>}
              {l.modality === 'whiteboard' && <label className="small">Desenho científico aprovado<select value={scene.whiteboard_asset_id ?? ''} onChange={(e)=>assignWhiteboardAsset(scene.id,e.target.value)}><option value="">— selecione um desenho —</option>{whiteboardAssets.map((asset)=><option key={asset.id} value={asset.id}>{asset.category} · {asset.title}</option>)}</select></label>}
              {scene.visual_path && <img src={`/api/studio/lessons/${l.id}/scenes/${scene.id}/visual`} alt={`Slide da cena ${scene.sequence}`} style={{ width: '100%', maxWidth: 760, borderRadius: 8, background: '#071b35' }} />}
              {scene.audio_path && <div className="stack"><audio controls preload="none" src={`/api/studio/lessons/${l.id}/scenes/${scene.id}/audio`} style={{ width: '100%' }} /><span className="small text-2">Áudio gerado · {scene.audio_duration_ms ? `${(scene.audio_duration_ms / 1000).toFixed(1)}s` : ''} · US$ {Number(scene.audio_cost_usd ?? 0).toFixed(4)}</span></div>}
            </article>)}
          </div>}
        </section>
      )}

      {d.research && (
        <details className="card">
          <summary><strong>Pesquisa científica ({d.research.sources.length} fontes)</strong></summary>
          <div className="prose" style={{ minHeight: 0 }} dangerouslySetInnerHTML={{ __html: renderMarkdown(d.research.text) }} />
          <ol className="small">{d.research.sources.map((s) => <li key={s.id}><strong>{s.id}</strong> <a href={s.url} target="_blank" rel="noopener noreferrer">{s.title}</a></li>)}</ol>
          {l.references_text.trim() && <><p className="small"><strong>Referências do professor</strong></p><ol className="small">{l.references_text.split('\n').filter((x) => x.trim()).map((r, i) => <li key={i}><strong>R{i + 1}</strong> {r}</li>)}</ol></>}
        </details>
      )}
      {d.plan && (
        <details className="card">
          <summary><strong>Plano de aula</strong></summary>
          <p className="small"><strong>Objetivos:</strong> {d.plan.objetivos.join(' · ')}</p>
          <ol className="small">{d.plan.capitulos.map((c, i) => <li key={i}><strong>{c.titulo}</strong> ({fmtNumber(c.minutos)} min){c.pontos.length ? `: ${c.pontos.join('; ')}` : ''}</li>)}</ol>
        </details>
      )}

      {checks && (
        <div className="card stack">
          <div className="row"><h2 style={{ margin: 0 }}>Conferência automática · versão {d.script!.version}</h2><span className="spacer" />{d.script!.approved_at && <span className="badge good">Aprovada</span>}</div>
          {checks.blocking.length > 0
            ? <div className="alert error small"><strong>Impede a aprovação:</strong><ul style={{ margin: '4px 0 0', paddingLeft: 18 }}>{checks.blocking.map((b) => <li key={b}>{b}</li>)}</ul></div>
            : <div className="alert success small">Nenhuma marcação pendente, conta errada ou fonte inexistente.</div>}
          <div className="grid grid-4">
            <div><div className="stat-label">Duração estimada</div><div className="stat-value" style={{ fontSize: '1.4rem' }}>{fmtNumber(checks.estimatedMinutes)} min</div><span className="stat-sub" style={{ color: checks.durationOk ? undefined : 'var(--critical)' }}>pedido: {checks.targetMinutes} min · {fmtNumber(checks.words)} palavras</span></div>
            <div><div className="stat-label">Marcações pendentes</div><div className="stat-value" style={{ fontSize: '1.4rem' }}>{checks.pendingMarkers}</div></div>
            <div><div className="stat-label">Contas no roteiro</div><div className="stat-value" style={{ fontSize: '1.4rem' }}>{checks.calculations.length}</div><span className="stat-sub">{checks.calculations.filter((c) => c.status === 'ok').length} conferidas</span></div>
            <div><div className="stat-label">Trechos sem fonte</div><div className="stat-value" style={{ fontSize: '1.4rem' }}>{checks.segmentsWithoutSource}</div><span className="stat-sub">aberturas e transições podem não ter</span></div>
          </div>
          {checks.calculations.length > 0 && (
            <table>
              <thead><tr><th>Trecho</th><th>Conta</th><th>Resultado</th></tr></thead>
              <tbody>{checks.calculations.map((c, i) => <tr key={i}><td className="small">{c.segment}</td><td className="mono small">{c.expression}</td><td className="small"><span className={`badge ${CALC[c.status]?.cls}`}>{CALC[c.status]?.label}</span> {c.status !== 'ok' && c.detail}</td></tr>)}</tbody>
            </table>
          )}
        </div>
      )}

      {d.review && (
        <div className="card stack">
          <h2 style={{ margin: 0 }}>Revisão técnica por IA {d.script && d.review.scriptVersion !== d.script.version && <span className="small text-2">(feita na versão {d.review.scriptVersion})</span>}</h2>
          <p className="small" style={{ margin: 0 }}>{d.review.resumo}</p>
          {d.review.problemas.length === 0 ? <p className="small text-2">Nenhum problema apontado.</p> : (
            <table>
              <thead><tr><th>Trecho</th><th>Gravidade</th><th>Problema</th><th>Sugestão</th></tr></thead>
              <tbody>{d.review.problemas.map((p, i) => <tr key={i}><td className="small">{p.trecho}</td><td><span className={`badge ${GRAV[p.gravidade]}`}>{p.gravidade}</span></td><td className="small">{p.descricao}</td><td className="small">{p.sugestao}</td></tr>)}</tbody>
            </table>
          )}
        </div>
      )}

      {script && (
        <div className="card stack">
          <div className="row">
            <h2 style={{ margin: 0 }}>Roteiro{draft ? ' (editando)' : ''}</h2><span className="spacer" />
            {draft && <><button type="button" onClick={() => setDraft(null)}>Descartar edição</button><button type="button" className="primary" onClick={saveVersion} disabled={busy}>Salvar nova versão</button></>}
          </div>
          {editable && !draft && <p className="small text-2" style={{ margin: 0 }}>Edite direto nos campos abaixo. Ao salvar, vira uma nova versão, conferida de novo; as anteriores ficam guardadas.</p>}
          {script.capitulos.map((c, ci) => (
            <div key={ci} className="stack">
              <h3 style={{ margin: '8px 0 0' }}>{ci + 1}. {c.titulo}</h3>
              {c.trechos.map((t, ti) => {
                const sid = segId(ci, ti);
                const calcs = checks?.calculations.filter((x) => x.segment === sid && x.status !== 'ok') ?? [];
                const issues = issuesBySeg.get(sid) ?? [];
                const flagged = calcs.length > 0 || issues.length > 0 || (checks?.markersBySegment.some((m) => m.segment === sid) ?? false);
                return (
                  <div key={ti} className={`studio-seg${flagged ? ' flagged' : ''}`}>
                    <div className="row small text-2"><strong>{sid}</strong><span>{VISUAL[t.visual.tipo] ?? t.visual.tipo}</span>{t.fontes.length > 0 && <span>Fontes: {t.fontes.join(', ')}</span>}</div>
                    {editable ? (
                      <div className="stack">
                        <textarea rows={3} value={t.fala} onChange={(e) => upd((s) => { s.capitulos[ci]!.trechos[ti]!.fala = e.target.value; })} aria-label={`Fala ${sid}`} />
                        <div className="grid grid-3" style={{ gap: 8 }}>
                          <label className="small">Tipo
                            <select value={t.visual.tipo} onChange={(e) => upd((s) => { s.capitulos[ci]!.trechos[ti]!.visual.tipo = e.target.value; })}>{Object.entries(VISUAL).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select>
                          </label>
                          <label className="small">Texto na tela<input value={t.visual.texto_tela} onChange={(e) => upd((s) => { s.capitulos[ci]!.trechos[ti]!.visual.texto_tela = e.target.value; })} /></label>
                          <label className="small">Fontes (S1, R1…)<input value={t.fontes.join(', ')} onChange={(e) => upd((s) => { s.capitulos[ci]!.trechos[ti]!.fontes = e.target.value.split(',').map((x) => x.trim()).filter(Boolean); })} /></label>
                        </div>
                        <div className="grid grid-2" style={{ gap: 8 }}>
                          <label className="small">O que aparece<input value={t.visual.descricao} onChange={(e) => upd((s) => { s.capitulos[ci]!.trechos[ti]!.visual.descricao = e.target.value; })} /></label>
                          <label className="small">Fórmula (LaTeX)<input className="mono" value={t.visual.formula} onChange={(e) => upd((s) => { s.capitulos[ci]!.trechos[ti]!.visual.formula = e.target.value; })} /></label>
                        </div>
                      </div>
                    ) : (
                      <>
                        <p style={{ margin: '4px 0' }}>{t.fala}</p>
                        {t.visual.texto_tela && <p className="small mono" style={{ margin: 0 }}>Na tela: {t.visual.texto_tela}</p>}
                        {t.visual.formula && <p className="small mono" style={{ margin: 0 }}>Fórmula: {t.visual.formula}</p>}
                        {t.visual.descricao && <p className="small text-2" style={{ margin: 0 }}>{t.visual.descricao}</p>}
                      </>
                    )}
                    {calcs.map((x, i) => <div key={i} className="small" style={{ color: 'var(--critical)' }}>{CALC[x.status]?.label}: {x.expression}. {x.detail}</div>)}
                    {issues.map((p, i) => <div key={i} className="small"><span className={`badge ${GRAV[p.gravidade]}`}>{p.gravidade}</span> {p.descricao}{p.sugestao ? ` → ${p.sugestao}` : ''}</div>)}
                  </div>
                );
              })}
            </div>
          ))}
          {script.exercicios.length > 0 && (
            <div>
              <h3>Exercícios</h3>
              <ol className="small">{script.exercicios.map((e, i) => <li key={i}>{e.pergunta}{e.alternativas.length ? <> ({e.alternativas.join(' · ')})</> : null} → <strong>{e.resposta}</strong>{e.explicacao ? ` — ${e.explicacao}` : ''}</li>)}</ol>
            </div>
          )}
        </div>
      )}

      {l.status === 'aguardando_aprovacao' && can('studio.approve') && d.script && !draft && (
        <div className="card stack">
          <h2 style={{ margin: 0 }}>Aprovação do professor · versão {d.script.version}</h2>
          <p className="small text-2" style={{ margin: 0 }}>Ao aprovar, esta versão fica congelada e é a única que segue para narração e vídeo. Se a revisão por IA apontou problema de gravidade alta, descreva o que foi verificado.</p>
          <textarea rows={2} value={note} onChange={(e) => setNote(e.target.value)} placeholder="Observação da aprovação (ex.: doses conferidas no capítulo 4 do livro)" />
          <div className="row"><button type="button" className="primary" onClick={approve} disabled={busy || (checks?.blocking.length ?? 0) > 0}>Aprovar roteiro</button>
            {(checks?.blocking.length ?? 0) > 0 && <span className="small" style={{ color: 'var(--critical)' }}>Resolva os itens da conferência automática antes de aprovar.</span>}</div>
        </div>
      )}

      {d.scripts.length > 0 && (
        <details className="card">
          <summary><strong>Versões do roteiro ({d.scripts.length})</strong></summary>
          <table>
            <thead><tr><th>Versão</th><th>Origem</th><th>Quando</th><th>Aprovação</th></tr></thead>
            <tbody>{d.scripts.map((s) => <tr key={s.id}><td>{s.version}</td><td className="small">{s.origin === 'ia' ? 'Gerada pela IA' : `Editada${s.created_by_name ? ` por ${s.created_by_name}` : ''}`}</td><td className="small">{fmtDateTime(s.created_at)}</td><td className="small">{s.approved_at ? `${fmtDateTime(s.approved_at)}${s.approved_by_name ? ` · ${s.approved_by_name}` : ''}${s.approval_note ? ` — ${s.approval_note}` : ''}` : '—'}</td></tr>)}</tbody>
          </table>
        </details>
      )}
    </div>
  );
}

// ------------------------------------------------------------ Professores
interface Teacher { id: string; name: string; specialty: string; bio: string; language: string; heygen_avatar_id: string; heygen_voice_id: string; voice_provider: string; voice_id: string; active: boolean; version: number; lessons?: number; has_consent?: boolean }
export function StudioTeachersPage() {
  const { can } = useAuth();
  const o = useOptions();
  const [list, setList] = useState<Teacher[] | null>(null);
  const [sel, setSel] = useState<string | null>(null);
  const [detail, setDetail] = useState<{ teacher: Teacher; consents: { id: string; scope: string; document_ref: string; signed_on: string; revoked_at: string | null; revoked_note: string; recorded_by_name: string | null }[]; courses: { id: string; title: string }[]; lessons: { id: string; topic: string; status: LessonStatus; created_at: string }[] } | null>(null);
  const [form, setForm] = useState<Partial<Teacher> & { course_ids?: string[] }>({});
  const [consent, setConsent] = useState({ document_ref: '', signed_on: '' });
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const manage = can('studio.teachers');

  const loadList = useCallback(() => api<{ teachers: Teacher[] }>('/studio/teachers').then((r) => setList(r.teachers)).catch((e) => setError(e.message)), []);
  const loadDetail = useCallback(async (id: string) => {
    const r = await api<NonNullable<typeof detail>>(`/studio/teachers/${id}`);
    setDetail(r); setForm({ ...r.teacher, course_ids: r.courses.map((c) => c.id) });
  }, []);
  useEffect(() => { loadList(); }, [loadList]);
  useEffect(() => { if (sel && sel !== 'novo') loadDetail(sel).catch((e) => setError(e.message)); else { setDetail(null); setForm({ name: '', specialty: '', bio: '', course_ids: [] }); } }, [sel, loadDetail]);

  const run = async (fn: () => Promise<void>) => { setBusy(true); setError(null); try { await fn(); await loadList(); } catch (e) { setError((e as Error).message); } finally { setBusy(false); } };
  const save = () => run(async () => {
    if (sel === 'novo') {
      const r = await api<{ teacher: Teacher }>('/studio/teachers', { method: 'POST', body: { name: form.name, specialty: form.specialty, bio: form.bio, course_ids: form.course_ids ?? [] } });
      setSel(r.teacher.id);
    } else if (detail) {
      const body: Record<string, unknown> = { version: detail.teacher.version };
      for (const k of ['name', 'specialty', 'bio', 'heygen_avatar_id', 'heygen_voice_id', 'voice_provider', 'voice_id', 'active', 'course_ids'] as const) if (form[k] !== undefined) body[k] = form[k];
      await api(`/studio/teachers/${detail.teacher.id}`, { method: 'PATCH', body });
      await loadDetail(detail.teacher.id);
    }
  });
  const addConsent = () => run(async () => {
    await api(`/studio/teachers/${detail!.teacher.id}/consents`, { method: 'POST', body: { scope: 'imagem_voz', ...consent } });
    setConsent({ document_ref: '', signed_on: '' });
    await loadDetail(detail!.teacher.id);
  });
  const revoke = (cid: string) => run(async () => {
    const note = window.prompt('Motivo ou data do pedido de revogação:') ?? '';
    if (note.trim().length < 3) return;
    await api(`/studio/consents/${cid}/revoke`, { method: 'POST', body: { note } });
    await loadDetail(detail!.teacher.id);
  });
  const hasConsent = detail?.consents.some((c) => !c.revoked_at) ?? false;

  return (
    <div className="stack">
      <div className="page-head">
        <div>
          <p className="small" style={{ margin: 0 }}><Link to="/studio">← Central de produção</Link></p>
          <h1>Professores</h1>
          <p>Cada professor precisa autorizar expressamente o uso da sua imagem e voz antes de ter avatar ou voz própria. Sem autorização vigente, as aulas usam a voz padrão e nenhum avatar.</p>
        </div>
        {manage && <button type="button" className="primary" onClick={() => setSel('novo')}>+ Novo professor</button>}
      </div>
      {error && <div className="alert error">{error}</div>}
      <div className="wa-layout">
        <div className="card wa-list">
          {list?.length === 0 && <p className="muted small">Nenhum professor cadastrado.</p>}
          {list?.map((t) => (
            <button key={t.id} type="button" className={`wa-item${sel === t.id ? ' active' : ''}`} onClick={() => setSel(t.id)}>
              <strong>{t.name}</strong>
              <span className="small text-2">{t.specialty || '—'} · {t.lessons ?? 0} aula(s)</span>
              <span className="small">{t.has_consent ? <span className="badge good">Autorização vigente</span> : <span className="badge neutral">Sem autorização</span>}</span>
            </button>
          ))}
        </div>
        {sel && (
          <div className="stack">
            <div className="card stack">
              <h2 style={{ margin: 0 }}>{sel === 'novo' ? 'Novo professor' : form.name}</h2>
              <div className="grid grid-2">
                <label>Nome completo *<input value={form.name ?? ''} disabled={!manage} onChange={(e) => setForm({ ...form, name: e.target.value })} /></label>
                <label>Especialidade<input value={form.specialty ?? ''} disabled={!manage} onChange={(e) => setForm({ ...form, specialty: e.target.value })} /></label>
              </div>
              <label>Minibiografia<textarea rows={3} value={form.bio ?? ''} disabled={!manage} onChange={(e) => setForm({ ...form, bio: e.target.value })} /></label>
              {o && (
                <label>Cursos vinculados
                  <select multiple size={Math.min(6, Math.max(2, o.catalog.length))} value={form.course_ids ?? []} disabled={!manage}
                    onChange={(e) => setForm({ ...form, course_ids: [...e.target.selectedOptions].map((x) => x.value) })}>
                    {o.catalog.map((c) => <option key={c.id} value={c.id}>{c.title}</option>)}
                  </select>
                </label>
              )}
              {sel !== 'novo' && (
                <fieldset className="consent-box" disabled={!manage || !hasConsent}>
                  <legend className="small"><strong>Avatar e voz</strong> {hasConsent ? '' : '(registre a autorização abaixo para liberar)'}</legend>
                  <div className="grid grid-2">
                    <label className="small">ID do avatar no HeyGen<input value={form.heygen_avatar_id ?? ''} onChange={(e) => setForm({ ...form, heygen_avatar_id: e.target.value })} /></label>
                    <label className="small">ID da voz no HeyGen<input value={form.heygen_voice_id ?? ''} onChange={(e) => setForm({ ...form, heygen_voice_id: e.target.value })} /></label>
                    <label className="small">Voz da narração
                      <select value={form.voice_provider ?? 'gemini'} onChange={(e) => setForm({ ...form, voice_provider: e.target.value })}>
                        <option value="gemini">Voz padrão (Gemini)</option><option value="elevenlabs">Voz clonada (ElevenLabs)</option><option value="heygen">Voz do HeyGen</option>
                      </select>
                    </label>
                    <label className="small">ID da voz clonada<input value={form.voice_id ?? ''} onChange={(e) => setForm({ ...form, voice_id: e.target.value })} /></label>
                  </div>
                </fieldset>
              )}
              {manage && <div className="row"><button type="button" className="primary" onClick={save} disabled={busy || !(form.name ?? '').trim()}>Salvar</button></div>}
            </div>

            {detail && (
              <div className="card stack">
                <h2 style={{ margin: 0 }}>Autorização de uso de imagem e voz</h2>
                {detail.consents.length === 0 && <p className="small text-2" style={{ margin: 0 }}>Nenhuma autorização registrada.</p>}
                {detail.consents.map((c) => (
                  <div key={c.id} className="row small">
                    <span className={`badge ${c.revoked_at ? 'bad' : 'good'}`}>{c.revoked_at ? 'Revogada' : 'Vigente'}</span>
                    <span>Assinada em {c.signed_on.slice(8, 10)}/{c.signed_on.slice(5, 7)}/{c.signed_on.slice(0, 4)} · {c.document_ref}{c.recorded_by_name ? ` · registrada por ${c.recorded_by_name}` : ''}</span>
                    {c.revoked_at && <span className="text-2">Revogada em {fmtDateTime(c.revoked_at)}: {c.revoked_note}</span>}
                    {!c.revoked_at && manage && <button type="button" className="danger" onClick={() => revoke(c.id)} disabled={busy}>Revogar</button>}
                  </div>
                ))}
                {manage && (
                  <div className="grid grid-3" style={{ alignItems: 'end' }}>
                    <label className="small">Onde está o termo assinado<input placeholder='ex.: "termo assinado, pasta RH 2026"' value={consent.document_ref} onChange={(e) => setConsent({ ...consent, document_ref: e.target.value })} /></label>
                    <label className="small">Data da assinatura<input type="date" value={consent.signed_on} onChange={(e) => setConsent({ ...consent, signed_on: e.target.value })} /></label>
                    <button type="button" onClick={addConsent} disabled={busy || consent.document_ref.trim().length < 5 || !consent.signed_on}>Registrar autorização</button>
                  </div>
                )}
                <p className="small text-2" style={{ margin: 0 }}>O texto do termo deve ser revisado por advogado. Revogar a autorização remove o avatar e a voz própria do cadastro.</p>
              </div>
            )}

            {detail && detail.lessons.length > 0 && (
              <div className="card">
                <h2>Videoaulas</h2>
                <ul className="small">{detail.lessons.map((x) => <li key={x.id}><Link to={`/studio/aulas/${x.id}`}>{x.topic}</Link> · {STATUS[x.status].label} · {fmtDateTime(x.created_at)}</li>)}</ul>
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
}


// ------------------------------------------------------------ Biblioteca de videoaulas aprovadas
export function StudioLibraryPage() {
  const [q, setQ] = useState('');
  const [course, setCourse] = useState('');
  const [teacher, setTeacher] = useState('');
  const [videos, setVideos] = useState<{ id: string; lesson_id: string; version: number; title: string; course_name: string; discipline: string; teacher_name: string; modality: Modality; duration_ms: number | null; approved_at: string; approved_by_name: string | null; approval_note: string }[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const search = useCallback(async () => {
    setBusy(true); setError(null);
    try { const params = new URLSearchParams({ q, course, teacher, limit: '100' }); const r = await api<{ videos: typeof videos }>(`/studio/library?${params}`); setVideos(r.videos); }
    catch (e) { setError((e as Error).message); } finally { setBusy(false); }
  }, [q, course, teacher]);
  useEffect(() => { void search(); }, [search]);
  return <div className="stack">
    <div className="page-head"><div><h1>Biblioteca de videoaulas</h1><p>Somente vídeos aprovados por um usuário com permissão de aprovação. Cada nova aprovação cria uma versão preservada.</p></div><Link className="btn" to="/studio">Voltar ao AI Studio</Link></div>
    <section className="card stack"><div className="grid grid-3"><label>Buscar tema, curso ou professor<input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Pesquisar…" /></label><label>Curso<input value={course} onChange={(e) => setCourse(e.target.value)} /></label><label>Professor<input value={teacher} onChange={(e) => setTeacher(e.target.value)} /></label></div><div className="row"><button type="button" onClick={() => void search()} disabled={busy}>Atualizar busca</button><span className="small text-2">{videos.length} vídeo(s)</span></div></section>
    {error && <div className="alert error">{error}</div>}
    {videos.length === 0 && !busy && <div className="card">Nenhum vídeo aprovado encontrado. Vídeos recém-gerados só aparecem aqui depois da aprovação humana.</div>}
    {videos.map((v) => <article className="card stack" key={v.id}><div className="row" style={{ justifyContent: 'space-between' }}><div><h3 style={{ margin: 0 }}>{v.title}</h3><p className="small text-2">{[v.course_name, v.discipline, v.teacher_name].filter(Boolean).join(' · ') || 'Sem metadados adicionais'}</p></div><span className="badge good">Versão {v.version}</span></div><video controls preload="metadata" src={`/api/studio/library/${v.id}/file`} style={{ width: '100%', maxWidth: 900 }} /><p className="small text-2">{MODALITY[v.modality]} · {v.duration_ms ? `${Math.round(v.duration_ms / 60000)} min` : 'Duração não registrada'} · Aprovado em {fmtDateTime(v.approved_at)}{v.approved_by_name ? ` por ${v.approved_by_name}` : ''}</p>{v.approval_note && <p className="small">Observação: {v.approval_note}</p>}<Link to={`/studio/aulas/${v.lesson_id}`}>Abrir aula de origem</Link></article>)}
  </div>;
}


// ------------------------------------------------------------ Biblioteca de desenhos vetoriais aprovados
export function StudioWhiteboardPage() {
  const { can } = useAuth();
  const [assets,setAssets] = useState<{id:string;title:string;category:string;description:string;status:string;created_by_name:string|null}[]>([]);
  const [title,setTitle] = useState(''); const [category,setCategory] = useState(''); const [description,setDescription] = useState(''); const [svg,setSvg] = useState('');
  const [status,setStatus] = useState<'pending'|'approved'|'rejected'>('pending'); const [error,setError] = useState<string|null>(null); const [message,setMessage] = useState<string|null>(null); const [busy,setBusy] = useState(false);
  const load = useCallback(()=>api<{assets:typeof assets}>(`/studio/whiteboard/assets?status=${status}`).then((r)=>setAssets(r.assets)).catch((e)=>setError(e.message)),[status]);
  useEffect(()=>{load();},[load]);
  const submit = async (e:React.FormEvent) => { e.preventDefault(); setBusy(true);setError(null);setMessage(null);try{await api('/studio/whiteboard/assets',{method:'POST',body:{title,category,description,svg}});setTitle('');setCategory('');setDescription('');setSvg('');setMessage('Desenho enviado para revisão. Ele ainda não pode ser usado nas aulas.');await load();}catch(e){setError((e as Error).message);}finally{setBusy(false);}};
  const review = async (id:string,decision:'approved'|'rejected') => {setBusy(true);setError(null);try{await api(`/studio/whiteboard/assets/${id}/review`,{method:'POST',body:{decision,note:''}});setMessage(decision==='approved'?'Desenho aprovado e disponível para as aulas.':'Desenho rejeitado.');await load();}catch(e){setError((e as Error).message);}finally{setBusy(false);}};
  return <div className="stack"><div className="page-head"><div><h1>Biblioteca de desenhos científicos</h1><p>SVGs vetoriais enviados pela equipe e liberados somente após revisão humana.</p></div></div>{error&&<div className="alert error">{error}</div>}{message&&<div className="alert success">{message}</div>}
    {can('studio.teachers')&&<form className="card stack" onSubmit={submit}><h2>Novo desenho vetorial</h2><div className="grid grid-2"><label>Título<input required minLength={3} value={title} onChange={e=>setTitle(e.target.value)}/></label><label>Categoria<input required minLength={2} placeholder="Anatomia, fisiologia, fórmula…" value={category} onChange={e=>setCategory(e.target.value)}/></label></div><label>Descrição<textarea value={description} onChange={e=>setDescription(e.target.value)} rows={2}/></label><label>Conteúdo SVG autocontido<textarea required value={svg} onChange={e=>setSvg(e.target.value)} rows={9} placeholder={'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1920 1080">…</svg>'} style={{fontFamily:'monospace'}}/></label><p className="small text-2">Limite de 500 KB. Elementos ativos, scripts, imagens externas, links e referências remotas são bloqueados. O desenho entra como pendente.</p><button className="primary" disabled={busy||!svg.trim()}>Enviar para revisão</button></form>}
    <section className="card stack"><div className="row"><h2 style={{margin:0}}>Desenhos</h2><select value={status} onChange={e=>setStatus(e.target.value as typeof status)}><option value="pending">Aguardando revisão</option><option value="approved">Aprovados</option><option value="rejected">Rejeitados</option></select></div>{assets.length===0?<p className="text-2">Nenhum desenho nesta categoria.</p>:assets.map(a=><article className="card" key={a.id}><div className="row"><strong>{a.title}</strong><span className="badge neutral">{a.category}</span><span className="badge">{a.status}</span></div>{a.description&&<p>{a.description}</p>}<div className="row">{a.status==='pending'&&can('studio.approve')&&<><button className="primary" disabled={busy} onClick={()=>review(a.id,'approved')}>Aprovar</button><button disabled={busy} onClick={()=>review(a.id,'rejected')}>Rejeitar</button></>}{(a.status==='approved'||can('studio.approve'))&&<img src={`/api/studio/whiteboard/assets/${a.id}/preview`} alt={a.title} style={{width:'100%',maxWidth:560,background:'#fff',borderRadius:8}}/>}</div></article>)}</section>
  </div>;
}
