import test from 'node:test';
import assert from 'node:assert/strict';
import { createHeyGenAvatarVideo, getHeyGenAvatarVideo } from '../src/studio/heygen.js';

test('HeyGen cria avatar na API v3 e mantém a chave somente no cabeçalho', async () => {
  let url = ''; let headers: RequestInit['headers'] | undefined; let payload = '';
  const fakeFetch: typeof fetch = async (input, init) => {
    url = String(input); headers = init?.headers; payload = String(init?.body);
    return new Response(JSON.stringify({ data: { video_id: 'video-123', status: 'waiting' } }), { status: 200 });
  };
  const result = await createHeyGenAvatarVideo({ apiKey: 'secret-key', avatarId: 'look-1', voiceId: 'voice-1', script: 'Olá, turma.', title: 'Aula piloto', idempotencyKey: 'studio-lesson-script', fetchFn: fakeFetch });
  assert.equal(url, 'https://api.heygen.com/v3/videos');
  assert.equal(new Headers(headers).get('x-api-key'), 'secret-key');
  assert.equal(new Headers(headers).get('Idempotency-Key'), 'studio-lesson-script');
  assert.equal(payload.includes('secret-key'), false);
  assert.match(payload, /"aspect_ratio":"16:9"/);
  assert.equal(result.videoId, 'video-123');
  assert.equal(result.status, 'waiting');
});

test('HeyGen rejeita credenciais ou avatar/voz ausentes antes de chamar a API', async () => {
  await assert.rejects(createHeyGenAvatarVideo({ apiKey: '', avatarId: 'a', voiceId: 'v', script: 'fala', title: 'x', idempotencyKey: 'x' }), /HEYGEN_API_KEY/);
  await assert.rejects(createHeyGenAvatarVideo({ apiKey: 'k', avatarId: '', voiceId: 'v', script: 'fala', title: 'x', idempotencyKey: 'x' }), /avatar e voz/);
});

test('HeyGen consulta status e URL sem iniciar nova geração', async () => {
  let url = '';
  const fakeFetch: typeof fetch = async (input) => {
    url = String(input);
    return new Response(JSON.stringify({ data: { video_id: 'video-123', status: 'completed', video_url: 'https://cdn.example/video.mp4', duration: 62.5 } }), { status: 200 });
  };
  const result = await getHeyGenAvatarVideo({ apiKey: 'key', videoId: 'video-123', fetchFn: fakeFetch });
  assert.equal(url, 'https://api.heygen.com/v3/videos/video-123');
  assert.equal(result.status, 'completed');
  assert.equal(result.duration, 62.5);
  assert.equal(result.videoUrl, 'https://cdn.example/video.mp4');
});

test('HeyGen propaga falha HTTP sem fingir geração', async () => {
  const fakeFetch: typeof fetch = async () => new Response(JSON.stringify({ error: { message: 'quota exceeded' } }), { status: 402 });
  await assert.rejects(createHeyGenAvatarVideo({ apiKey: 'k', avatarId: 'a', voiceId: 'v', script: 'fala', title: 'x', idempotencyKey: 'x', fetchFn: fakeFetch }), /HTTP 402/);
});

test('status "waiting" na fila conta como pendente; "cancelled" como falha', async () => {
  const { normalizeHeyGenStatus } = await import('../src/studio/heygen.js');
  assert.equal(normalizeHeyGenStatus('waiting'), 'pending', 'na fila não pode liberar nova geração paga');
  assert.equal(normalizeHeyGenStatus('queued'), 'pending');
  assert.equal(normalizeHeyGenStatus('processing'), 'processing');
  assert.equal(normalizeHeyGenStatus('cancelled'), 'failed');
  assert.equal(normalizeHeyGenStatus('algo-novo'), 'unknown');
});
