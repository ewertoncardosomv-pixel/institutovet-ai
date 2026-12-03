import test from 'node:test';
import assert from 'node:assert/strict';
import { normalizeGeminiAudio, parseWav, pcm16ToWav, synthesizeGemini } from '../src/studio/tts.js';

test('PCM 16-bit mono é encapsulado em WAV válido', () => {
  const pcm = Buffer.from([0, 0, 1, 0, 2, 0, 3, 0]);
  const wav = pcm16ToWav(pcm, 24_000);
  assert.equal(wav.toString('ascii', 0, 4), 'RIFF');
  assert.equal(wav.toString('ascii', 8, 12), 'WAVE');
  assert.equal(wav.readUInt32LE(24), 24_000);
  assert.equal(wav.readUInt32LE(40), pcm.length);
  assert.deepEqual(wav.subarray(44), pcm);
});

test('PCM inválido é rejeitado', () => {
  assert.throws(() => pcm16ToWav(Buffer.alloc(0)), /vazio ou inválido/);
  assert.throws(() => pcm16ToWav(Buffer.from([1])), /vazio ou inválido/);
});

test('WAV com bloco extra antes de "data" tem a duração calculada pelo bloco certo', () => {
  const pcm = Buffer.alloc(48_000); // 1 s em 24 kHz mono 16-bit
  const base = pcm16ToWav(pcm, 24_000);
  const list = Buffer.concat([Buffer.from('LIST'), Buffer.from([4, 0, 0, 0]), Buffer.from('INFO')]);
  const withList = Buffer.concat([base.subarray(0, 36), list, base.subarray(36)]);
  withList.writeUInt32LE(withList.length - 8, 4);
  assert.equal(parseWav(withList).durationMs, 1000);
  assert.throws(() => parseWav(Buffer.from('nada disso é wav')), /não é um WAV/);
});

test('áudio do Gemini: WAV (modelos atuais) é aceito como está; L16 (antigos) vira WAV', () => {
  const pcm = Buffer.alloc(4_800); // 100 ms
  const wav = pcm16ToWav(pcm, 24_000);
  const a = normalizeGeminiAudio(wav, 'audio/wav');
  assert.equal(a.durationMs, 100); assert.equal(a.wav, wav);
  const b = normalizeGeminiAudio(pcm, 'audio/L16;rate=24000');
  assert.equal(b.durationMs, 100); assert.equal(b.wav.toString('ascii', 0, 4), 'RIFF');
  assert.throws(() => normalizeGeminiAudio(Buffer.alloc(100), 'audio/mpeg'), /não suportado/);
});

test('Gemini TTS usa a API interactions, manda a chave só no cabeçalho e lê o áudio da resposta', async () => {
  let seenUrl = ''; let seenHeaders: RequestInit['headers']; let seenBody = '';
  const wav = pcm16ToWav(Buffer.alloc(48_000), 24_000); // 1 s
  const fakeFetch: typeof fetch = async (input, init) => {
    seenUrl = String(input); seenHeaders = init?.headers; seenBody = String(init?.body);
    return new Response(JSON.stringify({ steps: [
      { type: 'user_input', content: [{ type: 'text', text: 'Olá' }] },
      { type: 'model_output', content: [{ type: 'audio', data: wav.toString('base64') }] },
    ] }), { status: 200 });
  };
  const result = await synthesizeGemini({ apiKey: 'secret-test-key', model: 'gemini-3.8-flash-tts', voice: 'Kore', text: 'Olá, turma.', timeoutMs: 1000, fetchFn: fakeFetch });
  assert.equal(seenUrl, 'https://generativelanguage.googleapis.com/v1beta/interactions');
  assert.equal(new Headers(seenHeaders).get('x-goog-api-key'), 'secret-test-key');
  assert.equal(seenBody.includes('secret-test-key'), false);
  const body = JSON.parse(seenBody);
  assert.equal(body.model, 'gemini-3.8-flash-tts');
  assert.deepEqual(body.response_format, { type: 'audio' });
  assert.deepEqual(body.generation_config.speech_config, [{ voice: 'Kore' }]);
  assert.equal(body.input[0].content[0].text, 'Olá, turma.');
  assert.equal(result.durationMs, 1000);
  assert.equal(result.mimeType, 'audio/wav');
});

test('Gemini TTS informa erro HTTP sem simular áudio', async () => {
  const fakeFetch: typeof fetch = async () => new Response('quota exceeded', { status: 429 });
  await assert.rejects(
    synthesizeGemini({ apiKey: 'k', model: 'm', voice: 'Kore', text: 'x', timeoutMs: 1000, fetchFn: fakeFetch }),
    /HTTP 429: quota exceeded/,
  );
  const empty: typeof fetch = async () => new Response(JSON.stringify({ steps: [] }), { status: 200 });
  await assert.rejects(synthesizeGemini({ apiKey: 'k', model: 'm', voice: 'Kore', text: 'x', timeoutMs: 1000, fetchFn: empty }), /não retornou dados de áudio/);
});
