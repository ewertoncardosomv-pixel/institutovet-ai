import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';
import { loadConfig } from '../config.js';
import { createDb } from '../lib/db.js';
import { findPgTool } from '../backup/backup.js';
import { areSeparateDirectories, compareMigrations, nodeMajor } from '../lib/preflight.js';

let failures = 0;
let warnings = 0;
function pass(label: string, detail = '') { console.log(`  [OK] ${label}${detail ? ` — ${detail}` : ''}`); }
function warn(label: string, detail: string) { warnings++; console.log(`  [AVISO] ${label} — ${detail}`); }
function fail(label: string, detail: string) { failures++; console.log(`  [FALHA] ${label} — ${detail}`); }

function run(bin: string, args: string[], timeoutMs = 12_000): Promise<{ code: number | null; output: string; error?: string }> {
  return new Promise((resolve) => {
    let output = '';
    const child = spawn(bin, args, { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
    const timer = setTimeout(() => child.kill(), timeoutMs);
    child.stdout.on('data', (chunk: Buffer) => { output += chunk.toString(); });
    child.stderr.on('data', (chunk: Buffer) => { output += chunk.toString(); });
    child.on('error', (error) => { clearTimeout(timer); resolve({ code: null, output, error: error.message }); });
    child.on('close', (code) => { clearTimeout(timer); resolve({ code, output }); });
  });
}

async function writableDirectory(label: string, configuredPath: string): Promise<string | null> {
  const absolute = path.resolve(configuredPath);
  try {
    await mkdir(absolute, { recursive: true });
    const probe = path.join(absolute, `.ivai-diagnostico-${randomUUID()}.tmp`);
    await writeFile(probe, 'INSTITUTOVET AI diagnostic probe', { flag: 'wx' });
    await rm(probe, { force: true });
    pass(label, absolute);
    return absolute;
  } catch (error) {
    fail(label, `${absolute}: ${(error as Error).message}`);
    return null;
  }
}

async function main() {
  console.log('\nINSTITUTOVET AI — DIAGNÓSTICO DE AMBIENTE\n');
  const version = process.version;
  if (nodeMajor(version) >= 22) pass('Node.js', version); else fail('Node.js', `${version}; necessário Node 22 ou superior`);

  let config;
  try { config = loadConfig(); pass('Configuração .env', 'campos obrigatórios presentes; valores secretos ocultos'); }
  catch (error) { fail('Configuração .env', (error as Error).message); console.log(`\nResumo: ${failures} falha(s), ${warnings} aviso(s).`); process.exitCode = 1; return; }

  const db = createDb(config.DATABASE_URL);
  try {
    try {
      await db.query('SELECT version()');
      pass('PostgreSQL', 'conexão estabelecida');
      const appliedResult = await db.query<{ name: string }>('SELECT name FROM schema_migrations ORDER BY name');
      const migrationsDir = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'migrations');
      const available = (await readdir(migrationsDir)).filter((name) => name.endsWith('.sql')).sort();
      const comparison = compareMigrations(available, appliedResult.rows.map((row) => row.name));
      if (comparison.missing.length === 0 && comparison.unexpected.length === 0) pass('Migrações', `${available.length} aplicadas e sincronizadas`);
      else if (comparison.missing.length) fail('Migrações', `pendentes: ${comparison.missing.join(', ')}`);
      else warn('Migrações', `há registros que não existem no pacote: ${comparison.unexpected.join(', ')}`);
    } catch (error) { fail('PostgreSQL/migrações', (error as Error).message); }
  } finally { await db.end(); }

  const ffmpeg = config.FFMPEG_PATH.trim() || 'ffmpeg';
  const ffmpegResult = await run(ffmpeg, ['-version']);
  if (ffmpegResult.code === 0) {
    pass('FFmpeg', ffmpegResult.output.split(/\r?\n/)[0]?.trim() || 'disponível');
    const probeDir = await mkdtemp(path.join(os.tmpdir(), 'ivai-svg-probe-'));
    try {
      const svgPath = path.join(probeDir, 'probe.svg');
      await writeFile(svgPath, '<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16"><rect width="16" height="16" fill="#000"/></svg>');
      const svgResult = await run(ffmpeg, ['-hide_banner', '-loglevel', 'error', '-i', svgPath, '-frames:v', '1', '-f', 'null', '-']);
      if (svgResult.code === 0) pass('FFmpeg/SVG', 'decodificação SVG confirmada');
      else fail('FFmpeg/SVG', svgResult.error || svgResult.output.trim() || 'esta compilação não conseguiu decodificar SVG');
    } finally { await rm(probeDir, { recursive: true, force: true }); }
  } else fail('FFmpeg', ffmpegResult.error || 'não encontrado ou não executou; configure FFMPEG_PATH ou PATH');

  for (const tool of ['pg_dump', 'pg_restore'] as const) {
    try {
      const result = await run(findPgTool(tool, config), ['--version']);
      if (result.code === 0) pass(tool, result.output.trim().split(/\r?\n/)[0] || 'disponível');
      else fail(tool, result.error || `${tool} não executou corretamente`);
    } catch (error) { fail(tool, (error as Error).message); }
  }

  const media = await writableDirectory('Pasta de mídia', config.STUDIO_MEDIA_DIR);
  const mediaBackup = await writableDirectory('Pasta de backup de mídia', config.STUDIO_MEDIA_BACKUP_DIR);
  await writableDirectory('Pasta de backup PostgreSQL', config.BACKUP_DIR);
  if (config.BACKUP_COPY_DIR.trim()) await writableDirectory('Cópia externa de backup PostgreSQL', config.BACKUP_COPY_DIR);
  if (media && mediaBackup) {
    if (areSeparateDirectories(media, mediaBackup)) pass('Separação mídia/backup', 'pastas distintas, sem relação de aninhamento');
    else fail('Separação mídia/backup', 'as pastas não podem ser iguais nem uma ficar dentro da outra');
  }

  const configuredProviders: string[] = [
    ...(config.OPENAI_API_KEY ? ['OpenAI'] : []),
    ...(config.GEMINI_API_KEY ? ['Gemini'] : []),
    ...(config.ANTHROPIC_API_KEY ? ['Claude'] : []),
    ...(config.HEYGEN_API_KEY ? ['HeyGen'] : []),
  ];
  if (configuredProviders.length) pass('Provedores configurados', configuredProviders.join(', '));
  else warn('Provedores de IA', 'nenhuma chave configurada; adicione as chaves no .env do backend');

  const waValues = [config.WHATSAPP_TOKEN, config.WHATSAPP_PHONE_NUMBER_ID, config.WHATSAPP_APP_SECRET, config.WHATSAPP_VERIFY_TOKEN];
  if (waValues.every(Boolean)) warn('WhatsApp', 'credenciais presentes; webhook só funcionará com HTTPS público e configuração na Meta');
  else if (waValues.some(Boolean)) warn('WhatsApp', 'configuração parcial; preencha todas as quatro variáveis ou deixe todas vazias');
  else pass('WhatsApp', 'integração ainda não configurada');

  console.log(`\nResumo: ${failures} falha(s), ${warnings} aviso(s).`);
  if (failures) process.exitCode = 1;
  else console.log('Ambiente passou nas verificações automáticas. Ainda é necessário executar npm test, typecheck, build e uma aula piloto.');
}

main().catch((error) => { console.error(`Diagnóstico interrompido: ${(error as Error).message}`); process.exitCode = 1; });
