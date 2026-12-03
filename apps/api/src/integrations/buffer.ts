/**
 * Conector da API oficial do Buffer (GraphQL, https://api.buffer.com, chave pessoal "Bearer").
 * Referência: https://developers.buffer.com/reference.md
 *
 * O Buffer é quem publica nas redes, no horário marcado — o sistema só entrega posts já aprovados.
 * Mídia: o Buffer busca a imagem pela URL na hora de publicar, então a URL precisa ser pública,
 * direta (sem redirecionar para página de visualização), em https e estável até a publicação.
 */
import { IntegrationError, requestJson, type FetchLike } from './http.js';

export const BUFFER_API = 'https://api.buffer.com';

export interface BufferChannel { id: string; name: string; service: string; avatar: string; isDisconnected: boolean; isLocked: boolean }
export type BufferPostStatus = 'draft' | 'error' | 'needs_approval' | 'scheduled' | 'sending' | 'sent';
export interface BufferPost { id: string; status: BufferPostStatus | string; dueAt: string | null; sentAt: string | null; externalLink: string | null; error: string | null }
export type BufferMode = 'addToQueue' | 'customScheduled' | 'shareNow';
export type InstagramType = 'post' | 'story' | 'reel';

export interface CreatePostOptions {
  channelId: string;
  service: string;
  text: string;
  mode: BufferMode;
  dueAt?: string | null;
  imageUrl?: string | null;
  instagramType?: InstagramType;
}

const POST_FIELDS = 'id status dueAt sentAt externalLink error { message }';

/** Monta o input do createPost no formato documentado (CreatePostInput). Função pura, testável. */
export function buildCreatePostInput(o: CreatePostOptions): Record<string, unknown> {
  const input: Record<string, unknown> = {
    channelId: o.channelId,
    text: o.text,
    schedulingType: 'automatic',
    mode: o.mode,
    assets: o.imageUrl ? [{ image: { url: o.imageUrl } }] : [],
    source: 'institutovet-ai',
  };
  if (o.mode === 'customScheduled') {
    if (!o.dueAt) throw new IntegrationError('Buffer: informe a data e a hora da publicação.');
    input.dueAt = new Date(o.dueAt).toISOString();
  }
  if (o.service === 'instagram') {
    input.metadata = { instagram: { type: o.instagramType ?? 'post', shouldShareToFeed: true } };
  }
  return input;
}

/** Regras de cada rede checadas antes de mandar (o Buffer recusaria depois, com mensagem menos clara). */
export function validateForService(service: string, text: string, imageUrl: string | null | undefined): string | null {
  if (service === 'instagram' && !imageUrl) return 'O Instagram não aceita post só com texto: informe o endereço público da imagem.';
  if (!text.trim() && !imageUrl) return 'O post está vazio.';
  const limits: Record<string, number> = { instagram: 2200, facebook: 63206, linkedin: 3000, twitter: 280, threads: 500 };
  const max = limits[service];
  if (max && [...text].length > max) return `O texto tem ${[...text].length} caracteres; o limite do ${service} é ${max}.`;
  return null;
}

/** Endereço de imagem aceitável para o Buffer: https, público, sem credenciais embutidas. */
export function checkImageUrl(raw: string): string | null {
  let u: URL;
  try { u = new URL(raw); } catch { return 'Endereço da imagem inválido.'; }
  if (u.protocol !== 'https:') return 'A imagem precisa estar num endereço https:// (o Buffer exige).';
  if (u.username || u.password) return 'O endereço da imagem não pode conter usuário ou senha.';
  if (/^(localhost|127\.|10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(u.hostname)) return 'A imagem precisa estar num endereço público da internet, não no computador local.';
  return null;
}

export class BufferClient {
  constructor(private apiKey: string, private fetchFn: FetchLike = fetch) {}

  private async gql<T>(query: string, variables: Record<string, unknown> = {}): Promise<T> {
    if (!this.apiKey.trim()) throw new IntegrationError('Buffer não configurado: preencha BUFFER_API_KEY no .env e reinicie o sistema.');
    const body = await requestJson(this.fetchFn, 'Buffer', BUFFER_API, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${this.apiKey.trim()}` },
      body: JSON.stringify({ query, variables }),
    }) as { data?: T; errors?: { message?: string }[] } | null;
    if (body?.errors?.length) throw new IntegrationError(`Buffer: ${body.errors.map((e) => e.message ?? '').filter(Boolean).join('; ').slice(0, 400)}`);
    if (!body?.data) throw new IntegrationError('Buffer: resposta sem dados.');
    return body.data;
  }

  async organizations(): Promise<{ id: string; name: string }[]> {
    const d = await this.gql<{ account: { organizations: { id: string; name: string }[] } }>('query { account { organizations { id name } } }');
    return d.account.organizations;
  }

  async channels(): Promise<BufferChannel[]> {
    const orgs = await this.organizations();
    const all: BufferChannel[] = [];
    for (const org of orgs) {
      const d = await this.gql<{ channels: BufferChannel[] }>(
        'query($org: OrganizationId!) { channels(input: { organizationId: $org }) { id name service avatar isDisconnected isLocked } }', { org: org.id });
      all.push(...d.channels);
    }
    return all;
  }

  async createPost(o: CreatePostOptions): Promise<BufferPost> {
    const d = await this.gql<{ createPost: { __typename: string; message?: string; post?: Raw } }>(
      `mutation($input: CreatePostInput!) { createPost(input: $input) {
         __typename ... on PostActionSuccess { post { ${POST_FIELDS} } } ... on MutationError { message } } }`,
      { input: buildCreatePostInput(o) });
    const r = d.createPost;
    if (r.__typename !== 'PostActionSuccess' || !r.post) throw new IntegrationError(`Buffer recusou o post: ${r.message ?? r.__typename}`);
    return mapPost(r.post);
  }

  async post(id: string): Promise<BufferPost> {
    const d = await this.gql<{ post: Raw }>(`query($id: PostId!) { post(input: { id: $id }) { ${POST_FIELDS} } }`, { id });
    return mapPost(d.post);
  }

  async deletePost(id: string): Promise<void> {
    const d = await this.gql<{ deletePost: { __typename: string; message?: string } }>(
      'mutation($id: PostId!) { deletePost(input: { id: $id }) { __typename ... on MutationError { message } } }', { id });
    if (d.deletePost.__typename !== 'DeletePostSuccess') throw new IntegrationError(`Buffer não removeu o post: ${d.deletePost.message ?? d.deletePost.__typename}`);
  }

  async test(): Promise<{ message: string; details: Record<string, unknown> }> {
    const channels = await this.channels();
    const usable = channels.filter((c) => !c.isDisconnected && !c.isLocked);
    const list = channels.map((c) => `${c.name} (${c.service}${c.isDisconnected ? ', desconectado' : c.isLocked ? ', bloqueado no plano' : ''})`);
    return {
      message: channels.length
        ? `Conectado. ${usable.length} de ${channels.length} canal(is) pronto(s) para publicar: ${list.join(', ')}.`
        : 'Conectado, mas nenhuma rede está ligada no Buffer.',
      details: { channels: channels.map(({ id, name, service, isDisconnected, isLocked }) => ({ id, name, service, isDisconnected, isLocked })) },
    };
  }
}

interface Raw { id: string; status: string; dueAt?: string | null; sentAt?: string | null; externalLink?: string | null; error?: { message?: string } | null }
function mapPost(p: Raw): BufferPost {
  return { id: p.id, status: p.status, dueAt: p.dueAt ?? null, sentAt: p.sentAt ?? null, externalLink: p.externalLink ?? null, error: p.error?.message ?? null };
}
