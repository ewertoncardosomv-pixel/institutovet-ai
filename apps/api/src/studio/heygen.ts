export interface HeyGenVideoStatus {
  videoId: string;
  status: 'pending' | 'processing' | 'completed' | 'failed' | 'unknown';
  videoUrl: string | null;
  failureMessage: string | null;
  duration: number | null;
}

/**
 * A API devolve "waiting"/"queued" para vídeos na fila e "cancelled" para cancelados.
 * Fila conta como "pending": assim o sistema não deixa disparar (e pagar) uma segunda geração.
 */
export function normalizeHeyGenStatus(raw: string | undefined): HeyGenVideoStatus['status'] {
  switch ((raw ?? '').toLowerCase()) {
    case 'pending': case 'waiting': case 'queued': return 'pending';
    case 'processing': return 'processing';
    case 'completed': return 'completed';
    case 'failed': case 'cancelled': case 'canceled': return 'failed';
    default: return 'unknown';
  }
}

function messageFrom(body: unknown): string {
  if (body && typeof body === 'object') {
    const x = body as { error?: unknown; message?: unknown };
    if (typeof x.message === 'string') return x.message;
    if (typeof x.error === 'string') return x.error;
    if (x.error && typeof x.error === 'object' && 'message' in x.error && typeof x.error.message === 'string') return x.error.message;
  }
  return 'Resposta não reconhecida da API HeyGen.';
}

async function readJson(response: Response): Promise<unknown> {
  const raw = await response.text();
  try { return raw ? JSON.parse(raw) as unknown : {}; }
  catch { throw new Error(`HeyGen retornou uma resposta inválida (HTTP ${response.status}).`); }
}

/** Cria um vídeo de avatar usando a API oficial v3. A chave permanece exclusivamente no backend. */
export async function createHeyGenAvatarVideo(input: {
  apiKey: string; avatarId: string; voiceId: string; script: string; title: string; idempotencyKey: string;
  aspectRatio?: '16:9' | '9:16'; resolution?: '720p' | '1080p'; fetchFn?: typeof fetch;
}): Promise<{ videoId: string; status: string }> {
  if (!input.apiKey) throw new Error('HEYGEN_API_KEY não está configurada no backend.');
  if (!input.avatarId.trim() || !input.voiceId.trim()) throw new Error('O professor precisa ter avatar e voz HeyGen cadastrados.');
  const script = input.script.trim();
  if (!script) throw new Error('O roteiro aprovado não possui falas para o avatar.');
  if (script.length > 100_000) throw new Error('O roteiro excede o limite interno de 100.000 caracteres para uma única geração de avatar. Divida a aula em blocos.');
  const response = await (input.fetchFn ?? fetch)('https://api.heygen.com/v3/videos', {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-api-key': input.apiKey, 'Idempotency-Key': input.idempotencyKey },
    body: JSON.stringify({
      type: 'avatar', avatar_id: input.avatarId, voice_id: input.voiceId, script,
      title: input.title.slice(0, 200), aspect_ratio: input.aspectRatio ?? '16:9',
      resolution: input.resolution ?? '1080p', output_format: 'mp4',
      caption: { file_format: 'srt', style: 'default' },
    }),
    signal: AbortSignal.timeout(30_000),
  });
  const body = await readJson(response) as { data?: { video_id?: string; status?: string } };
  if (!response.ok) throw new Error(`HeyGen não aceitou a geração (HTTP ${response.status}): ${messageFrom(body)}`);
  const videoId = body.data?.video_id;
  if (!videoId) throw new Error('HeyGen não retornou o identificador do vídeo.');
  return { videoId, status: body.data?.status ?? 'pending' };
}

/** Consulta o processamento de um vídeo sem iniciar uma nova geração. */
export async function getHeyGenAvatarVideo(input: {
  apiKey: string; videoId: string; fetchFn?: typeof fetch;
}): Promise<HeyGenVideoStatus> {
  if (!input.apiKey) throw new Error('HEYGEN_API_KEY não está configurada no backend.');
  const response = await (input.fetchFn ?? fetch)(`https://api.heygen.com/v3/videos/${encodeURIComponent(input.videoId)}`, {
    headers: { 'x-api-key': input.apiKey }, signal: AbortSignal.timeout(20_000),
  });
  const body = await readJson(response) as { data?: { video_id?: string; id?: string; status?: string; video_url?: string; failure_message?: string; duration?: number } };
  if (!response.ok) throw new Error(`Falha ao consultar HeyGen (HTTP ${response.status}): ${messageFrom(body)}`);
  const data = body.data;
  if (!data) throw new Error('HeyGen não retornou os dados do vídeo.');
  const status = normalizeHeyGenStatus(data.status);
  return {
    videoId: data.video_id ?? data.id ?? input.videoId, status,
    videoUrl: data.video_url ?? null, failureMessage: data.failure_message ?? null,
    duration: typeof data.duration === 'number' ? data.duration : null,
  };
}
