import { useEffect, useMemo, useState, type FormEvent } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { api, type ProviderInfo } from '../lib/api';
import { useAuth } from '../lib/auth';
import { fmtDateTime } from '../lib/format';
import { STATUS_INFO, TYPE_LABEL, type ContentStatus, type ContentType } from '../lib/content';
import { CATALOG_STATUS, KIND_LABEL, type CatalogKind, type CatalogStatus } from './Catalog';

interface Item {
  id: string; kind: CatalogKind; status: CatalogStatus; title: string; subtitle: string; authors: string; summary: string;
  audience: string; outcomes: string; program: string; differentials: string;
  modality: 'online' | 'presencial' | 'hibrido' | null; workload_hours: number | null; start_date: string | null;
  location: string; certificate: boolean | null; pages: number | null; formats: string; isbn: string;
  price_cents: number | null; price_note: string; sales_url: string; internal_notes: string; version: number; updated_at: string;
}
interface LinkedContent { id: string; type: ContentType; status: ContentStatus; title: string; updated_at: string }
interface Piece { id: string; name: string; description: string }

/** Estado do formulário: tudo como texto, convertido ao salvar. */
type Form = {
  title: string; subtitle: string; authors: string; summary: string; audience: string; outcomes: string; program: string;
  differentials: string; modality: '' | 'online' | 'presencial' | 'hibrido'; workload_hours: string; start_date: string;
  location: string; certificate: '' | 'sim' | 'nao'; pages: string; formats: string; isbn: string; price: string;
  price_note: string; sales_url: string; internal_notes: string;
};

const EMPTY: Form = {
  title: '', subtitle: '', authors: '', summary: '', audience: '', outcomes: '', program: '', differentials: '', modality: '',
  workload_hours: '', start_date: '', location: '', certificate: '', pages: '', formats: '', isbn: '', price: '', price_note: '',
  sales_url: '', internal_notes: '',
};

const centsToText = (c: number | null) => (c === null ? '' : (c / 100).toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 }));
/** "1.497,00", "1497", "1497.5" → centavos. Devolve undefined se inválido. */
function parsePrice(s: string): number | null | undefined {
  const t = s.trim().replace(/^R\$\s*/i, '');
  if (!t) return null;
  const norm = t.includes(',') ? t.replace(/\./g, '').replace(',', '.') : t;
  if (!/^\d+(\.\d{1,2})?$/.test(norm)) return undefined;
  return Math.round(Number(norm) * 100);
}
function parseNum(s: string, int = false): number | null | undefined {
  const t = s.trim().replace(',', '.');
  if (!t) return null;
  const n = Number(t);
  if (!Number.isFinite(n) || n <= 0 || (int && !Number.isInteger(n))) return undefined;
  return n;
}

function toForm(i: Item): Form {
  return {
    title: i.title, subtitle: i.subtitle, authors: i.authors, summary: i.summary, audience: i.audience, outcomes: i.outcomes,
    program: i.program, differentials: i.differentials, modality: i.modality ?? '',
    workload_hours: i.workload_hours === null ? '' : String(i.workload_hours).replace('.', ','),
    start_date: i.start_date ?? '', location: i.location, certificate: i.certificate === null ? '' : i.certificate ? 'sim' : 'nao',
    pages: i.pages === null ? '' : String(i.pages), formats: i.formats, isbn: i.isbn, price: centsToText(i.price_cents),
    price_note: i.price_note, sales_url: i.sales_url, internal_notes: i.internal_notes,
  };
}

export function CatalogItemPage() {
  const { id, kind: newKind } = useParams();
  const navigate = useNavigate();
  const { can } = useAuth();
  const isNew = !id;
  const [item, setItem] = useState<Item | null>(null);
  const [contents, setContents] = useState<LinkedContent[]>([]);
  const [form, setForm] = useState<Form>(EMPTY);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState<string | null>(null);
  const kind: CatalogKind = item?.kind ?? (newKind === 'ebook' ? 'ebook' : 'course');
  const editable = can('catalog.edit');

  const load = async () => {
    if (!id) return;
    try {
      const r = await api<{ item: Item; contents: LinkedContent[] }>(`/catalog/${id}`);
      setItem(r.item);
      setContents(r.contents);
      setForm(toForm(r.item));
      setError(null);
    } catch (e) {
      setError((e as Error).message);
    }
  };
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => { setItem(null); setForm(EMPTY); setContents([]); load(); }, [id]);

  const dirty = useMemo(() => (item ? JSON.stringify(toForm(item)) !== JSON.stringify(form) : form.title !== ''), [item, form]);
  const set = <K extends keyof Form>(k: K) => (e: { target: { value: string } }) => { setForm((f) => ({ ...f, [k]: e.target.value as Form[K] })); setSaved(null); };

  const buildPayload = (): Record<string, unknown> | string => {
    const price = parsePrice(form.price);
    if (price === undefined) return 'Preço inválido. Use, por exemplo, 1.497,00 (ou 0 para gratuito).';
    const hours = parseNum(form.workload_hours);
    if (hours === undefined) return 'Carga horária inválida. Use, por exemplo, 16 ou 20,5.';
    const pages = parseNum(form.pages, true);
    if (pages === undefined) return 'Número de páginas inválido.';
    return {
      title: form.title, subtitle: form.subtitle, authors: form.authors, summary: form.summary, audience: form.audience,
      outcomes: form.outcomes, program: form.program, differentials: form.differentials,
      modality: kind === 'course' && form.modality ? form.modality : null,
      workload_hours: kind === 'course' ? hours : null,
      start_date: kind === 'course' && form.start_date ? form.start_date : null,
      location: kind === 'course' ? form.location : '',
      certificate: kind === 'course' && form.certificate ? form.certificate === 'sim' : null,
      pages: kind === 'ebook' ? pages : null,
      formats: kind === 'ebook' ? form.formats : '', isbn: kind === 'ebook' ? form.isbn : '',
      price_cents: price, price_note: form.price_note, sales_url: form.sales_url.trim(), internal_notes: form.internal_notes,
    };
  };

  const save = async (e?: FormEvent, status?: CatalogStatus) => {
    e?.preventDefault();
    const payload = buildPayload();
    if (typeof payload === 'string') { setError(payload); return; }
    setBusy(true);
    setError(null);
    try {
      if (isNew) {
        const r = await api<{ item: Item }>('/catalog', { method: 'POST', body: { kind, ...payload } });
        navigate(`/catalogo/${r.item.id}`, { replace: true });
        return;
      }
      const r = await api<{ item: Item }>(`/catalog/${id}`, { method: 'PUT', body: { version: item!.version, ...payload, ...(status ? { status } : {}) } });
      setItem(r.item);
      setForm(toForm(r.item));
      setSaved(status ? `Situação alterada para "${CATALOG_STATUS[status].label}".` : 'Alterações salvas.');
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  if (!isNew && !item) return error ? <div className="alert error">{error}</div> : <p className="muted">Carregando…</p>;

  const missing = [
    !form.summary.trim() && 'resumo',
    !form.audience.trim() && 'público',
    !form.outcomes.trim() && 'o que se aprende',
    !form.program.trim() && (kind === 'course' ? 'programa' : 'sumário'),
    !form.authors.trim() && (kind === 'course' ? 'professores' : 'autores'),
    !form.price.trim() && 'preço',
    !form.sales_url.trim() && 'link de venda',
  ].filter(Boolean) as string[];

  return (
    <div className="stack">
      <div className="page-head">
        <div>
          <p className="small" style={{ margin: 0 }}><Link to="/catalogo">← Cursos e eBooks</Link></p>
          <h1>{isNew ? `Novo ${KIND_LABEL[kind]}` : item!.title}</h1>
          {item && (
            <div className="row small text-2">
              <span>{KIND_LABEL[kind]}</span>
              <span className={`badge ${CATALOG_STATUS[item.status].cls}`}>{CATALOG_STATUS[item.status].label}</span>
              <span>versão {item.version} · atualizado em {fmtDateTime(item.updated_at)}</span>
            </div>
          )}
        </div>
        {item && editable && (
          <div className="row">
            {item.status !== 'active' && <button type="button" onClick={() => save(undefined, 'active')} disabled={busy || dirty}>Marcar como à venda</button>}
            {item.status === 'active' && <button type="button" onClick={() => save(undefined, 'draft')} disabled={busy || dirty}>Voltar para preparação</button>}
            {item.status !== 'archived' && <button type="button" onClick={() => save(undefined, 'archived')} disabled={busy || dirty}>Arquivar</button>}
          </div>
        )}
      </div>

      <div className="alert info small">
        Preencha só com <strong>informações reais</strong>. As IAs usam exclusivamente esta ficha. O que estiver vazio aparece nos textos como
        <strong> [INFORMAÇÃO NECESSÁRIA]</strong>, e o texto não pode ser aprovado enquanto essa marcação existir. As notas internas nunca são enviadas às IAs.
      </div>
      {error && <div className="alert error">{error}</div>}
      {saved && <div className="alert success">{saved}</div>}

      <form className="stack" onSubmit={save}>
        <fieldset disabled={!editable || busy} className="stack" style={{ border: 0, padding: 0, margin: 0 }}>
          <div className="card">
            <h2>Identificação</h2>
            <div className="field"><label htmlFor="c-title">Título *</label><input id="c-title" value={form.title} onChange={set('title')} required minLength={3} maxLength={300} /></div>
            <div className="field"><label htmlFor="c-sub">Subtítulo</label><input id="c-sub" value={form.subtitle} onChange={set('subtitle')} maxLength={300} /></div>
            <div className="field">
              <label htmlFor="c-auth">{kind === 'course' ? 'Professores' : 'Autores'} (nome e minicurrículo real)</label>
              <textarea id="c-auth" value={form.authors} onChange={set('authors')} maxLength={3000} style={{ minHeight: 70 }}
                placeholder={kind === 'course' ? 'Ex.: Prof. Nome Sobrenome — médico-veterinário, MSc, especialista em ...' : 'Ex.: Nome Sobrenome — médico-veterinário, ...'} />
            </div>
          </div>

          <div className="card">
            <h2>Conteúdo</h2>
            <div className="field"><label htmlFor="c-sum">Resumo — do que se trata</label><textarea id="c-sum" value={form.summary} onChange={set('summary')} maxLength={5000} style={{ minHeight: 80 }} /></div>
            <div className="field"><label htmlFor="c-aud">Para quem é</label><textarea id="c-aud" value={form.audience} onChange={set('audience')} maxLength={2000} style={{ minHeight: 60 }}
              placeholder="Ex.: médicos-veterinários clínicos de pequenos animais e residentes" /></div>
            <div className="field"><label htmlFor="c-out">O que a pessoa aprende (um item por linha)</label><textarea id="c-out" value={form.outcomes} onChange={set('outcomes')} maxLength={5000} style={{ minHeight: 90 }} /></div>
            <div className="field"><label htmlFor="c-prog">{kind === 'course' ? 'Programa (módulos/aulas)' : 'Sumário (capítulos)'}</label><textarea id="c-prog" value={form.program} onChange={set('program')} maxLength={15000} style={{ minHeight: 120 }} /></div>
            <div className="field"><label htmlFor="c-dif">Diferenciais reais</label><textarea id="c-dif" value={form.differentials} onChange={set('differentials')} maxLength={3000} style={{ minHeight: 60 }}
              placeholder={kind === 'course' ? 'Ex.: aulas práticas com peças anatômicas; turmas de até 20 alunos' : 'Ex.: 120 ilustrações próprias; casos clínicos comentados'} /></div>
          </div>

          {kind === 'course' ? (
            <div className="card">
              <h2>Realização</h2>
              <div className="grid grid-3">
                <div className="field"><label htmlFor="c-mod">Modalidade</label>
                  <select id="c-mod" value={form.modality} onChange={set('modality')}>
                    <option value="">Não informada</option><option value="online">Online</option><option value="presencial">Presencial</option><option value="hibrido">Híbrido</option>
                  </select></div>
                <div className="field"><label htmlFor="c-h">Carga horária (horas)</label><input id="c-h" value={form.workload_hours} onChange={set('workload_hours')} inputMode="decimal" placeholder="Ex.: 16" /></div>
                <div className="field"><label htmlFor="c-cert">Certificado</label>
                  <select id="c-cert" value={form.certificate} onChange={set('certificate')}>
                    <option value="">Não informado</option><option value="sim">Sim</option><option value="nao">Não</option>
                  </select></div>
                <div className="field"><label htmlFor="c-date">Data de início</label><input id="c-date" type="date" value={form.start_date} onChange={set('start_date')} /></div>
                {form.modality !== 'online' && (
                  <div className="field" style={{ gridColumn: 'span 2' }}><label htmlFor="c-loc">Local</label><input id="c-loc" value={form.location} onChange={set('location')} maxLength={500} placeholder="Ex.: Florianópolis/SC — endereço" /></div>
                )}
              </div>
            </div>
          ) : (
            <div className="card">
              <h2>Publicação</h2>
              <div className="grid grid-3">
                <div className="field"><label htmlFor="c-pg">Páginas</label><input id="c-pg" value={form.pages} onChange={set('pages')} inputMode="numeric" /></div>
                <div className="field"><label htmlFor="c-fmt">Formatos</label><input id="c-fmt" value={form.formats} onChange={set('formats')} maxLength={300} placeholder="Ex.: PDF, ePub, impresso 16×23 cm" /></div>
                <div className="field"><label htmlFor="c-isbn">ISBN</label><input id="c-isbn" value={form.isbn} onChange={set('isbn')} maxLength={40} /></div>
              </div>
            </div>
          )}

          <div className="card">
            <h2>Venda</h2>
            <div className="grid grid-3">
              <div className="field"><label htmlFor="c-price">Preço (R$)</label><input id="c-price" value={form.price} onChange={set('price')} inputMode="decimal" placeholder="Ex.: 1.497,00 — ou 0 se gratuito" /></div>
              <div className="field" style={{ gridColumn: 'span 2' }}><label htmlFor="c-pn">Condição de pagamento (só se for real)</label><input id="c-pn" value={form.price_note} onChange={set('price_note')} maxLength={300} placeholder="Ex.: em até 12x no cartão" /></div>
            </div>
            <div className="field"><label htmlFor="c-url">Link de venda ou inscrição</label><input id="c-url" type="url" value={form.sales_url} onChange={set('sales_url')} maxLength={1000} placeholder="https://" /></div>
          </div>

          <div className="card">
            <h2>Notas internas</h2>
            <div className="field" style={{ marginBottom: 0 }}><label htmlFor="c-int">Uso interno — nunca enviado às IAs</label><textarea id="c-int" value={form.internal_notes} onChange={set('internal_notes')} maxLength={5000} style={{ minHeight: 60 }} /></div>
          </div>
        </fieldset>

        {editable && (
          <div className="row">
            <button className="primary" type="submit" disabled={busy || !dirty || form.title.trim().length < 3}>{busy ? 'Salvando…' : isNew ? `Cadastrar ${KIND_LABEL[kind]}` : 'Salvar alterações'}</button>
            {dirty && !isNew && <span className="small text-2">Há alterações não salvas.</span>}
          </div>
        )}
      </form>

      {item && (
        <GeneratePanel item={item} dirty={dirty} missing={missing} onDone={load} />
      )}

      {item && (
        <div className="card table-wrap">
          <h2>Textos gerados para este {KIND_LABEL[kind].toLowerCase()}</h2>
          <table>
            <thead><tr><th>Título</th><th>Tipo</th><th>Situação</th><th>Atualizado</th></tr></thead>
            <tbody>
              {contents.length === 0 && <tr><td colSpan={4} className="empty">Nenhum texto gerado ainda.</td></tr>}
              {contents.map((c) => (
                <tr key={c.id}>
                  <td><Link to={`/conteudos/${c.id}`}>{c.title}</Link></td>
                  <td className="text-2">{TYPE_LABEL[c.type]}</td>
                  <td><span className={`badge ${STATUS_INFO[c.status].cls}`}>{STATUS_INFO[c.status].label}</span></td>
                  <td className="small text-2">{fmtDateTime(c.updated_at)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

function GeneratePanel({ item, dirty, missing, onDone }: { item: Item; dirty: boolean; missing: string[]; onDone: () => void }) {
  const { can } = useAuth();
  const [pieces, setPieces] = useState<Piece[]>([]);
  const [providers, setProviders] = useState<ProviderInfo[]>([]);
  const [piece, setPiece] = useState('pagina_vendas');
  const [provider, setProvider] = useState('');
  const [extra, setExtra] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [created, setCreated] = useState<string | null>(null);
  const allowed = can('ai.use') && can('content.edit');

  useEffect(() => {
    if (!allowed) return;
    api<{ pieces: Piece[] }>('/catalog/pieces').then((r) => setPieces(r.pieces)).catch(() => {});
    api<{ providers: ProviderInfo[] }>('/ai/providers').then((r) => {
      setProviders(r.providers);
      const conf = r.providers.filter((p) => p.configured);
      setProvider(conf.find((p) => p.id === 'anthropic')?.id ?? conf[0]?.id ?? '');
    }).catch(() => {});
  }, [allowed]);

  if (!allowed) return null;

  const generate = async () => {
    setBusy(true);
    setError(null);
    setCreated(null);
    try {
      const r = await api<{ contentId: string }>(`/catalog/${item.id}/generate`, { method: 'POST', body: { piece, provider, extra } });
      setCreated(r.contentId);
      onDone();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="card">
      <h2>Gerar textos com IA</h2>
      {item.status === 'archived' && <div className="alert error small">Este cadastro está arquivado. Reative-o para gerar textos.</div>}
      {missing.length > 0 && (
        <div className="alert info small">Ainda sem: <strong>{missing.join(', ')}</strong>. Se esses dados forem necessários, o texto vai sair com [INFORMAÇÃO NECESSÁRIA].</div>
      )}
      <div className="grid grid-3" style={{ marginBottom: 14 }}>
        {pieces.map((p) => (
          <button type="button" key={p.id} className={`template-card ${piece === p.id ? 'on' : ''}`} onClick={() => setPiece(p.id)}>
            <strong>{p.name}</strong>
            <span className="small text-2">{p.description}</span>
          </button>
        ))}
      </div>
      <div className="grid grid-3">
        <div className="field">
          <label htmlFor="g-prov">IA que escreve</label>
          <select id="g-prov" value={provider} onChange={(e) => setProvider(e.target.value)}>
            {providers.map((p) => <option key={p.id} value={p.id} disabled={!p.configured}>{p.label}{p.configured ? '' : ' (sem chave)'}</option>)}
          </select>
        </div>
        <div className="field" style={{ gridColumn: 'span 2' }}>
          <label htmlFor="g-extra">Orientação extra (opcional)</label>
          <input id="g-extra" value={extra} onChange={(e) => setExtra(e.target.value)} maxLength={2000} placeholder="Ex.: dar destaque às aulas práticas; tom mais direto" />
        </div>
      </div>
      <div className="row">
        <button className="primary" type="button" onClick={generate} disabled={busy || dirty || !provider || item.status === 'archived'}>
          {busy ? 'Escrevendo… (pode levar até 1 minuto)' : 'Gerar rascunho'}
        </button>
        {dirty && <span className="small text-2">Salve as alterações antes: a IA usa a ficha salva.</span>}
      </div>
      {error && <div className="alert error" style={{ marginTop: 12 }}>{error}</div>}
      {created && (
        <div className="alert success" style={{ marginTop: 12 }}>
          Rascunho criado na Central de Conteúdo. <Link to={`/conteudos/${created}`}>Abrir para revisar</Link>.
        </div>
      )}
    </div>
  );
}
