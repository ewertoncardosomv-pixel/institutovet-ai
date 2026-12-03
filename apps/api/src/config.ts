import { z } from 'zod';

/**
 * Configuração lida do ambiente (.env). Validada na inicialização:
 * se algo obrigatório faltar, o servidor não sobe e diz exatamente o quê.
 */
const schema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  PORT: z.coerce.number().int().positive().default(3333),
  // Endereço em que a API escuta. Fora do Docker, use 127.0.0.1; dentro do contêiner, 0.0.0.0.
  HOST: z.string().trim().min(1).default('127.0.0.1'),
  ADMIN_ORIGIN: z.string().url().default('http://localhost:5173'),
  // Lista explícita de proxies confiáveis (IPs/CIDRs). Evita confiar em X-Forwarded-For de qualquer origem.
  TRUST_PROXY: z.string().trim().min(1).default('127.0.0.1'),
  DATABASE_URL: z.string().min(1, 'DATABASE_URL é obrigatória'),
  JWT_SECRET: z.string().min(32, 'JWT_SECRET precisa ter pelo menos 32 caracteres'),
  SESSION_HOURS: z.coerce.number().positive().default(12),

  OPENAI_API_KEY: z.string().optional().default(''),
  OPENAI_MODEL: z.string().default('gpt-6.1-sol'),
  OPENAI_TTS_MODEL: z.string().default('tts-1'),
  OPENAI_TTS_VOICE: z.string().default('nova'),
  OPENAI_IMAGE_MODEL: z.string().default('gpt-image-2.5-flare'),
  GEMINI_API_KEY: z.string().optional().default(''),
  GEMINI_MODEL: z.string().default('gemini-3.7-flash'),
  GEMINI_TTS_MODEL: z.string().default('gemini-3.8-flash-tts'),
  GEMINI_TTS_VOICE: z.string().default('Kore'),
  GEMINI_TTS_USD_PER_MIN: z.coerce.number().nonnegative().default(0.0135),
  STUDIO_MEDIA_DIR: z.string().default('../../studio-media'),
  STUDIO_MEDIA_BACKUP_DIR: z.string().default('../../backups/studio-media'),
  STUDIO_MEDIA_BACKUP_INTERVAL_HOURS: z.coerce.number().positive().default(24),
  STUDIO_MEDIA_BACKUP_KEEP: z.coerce.number().int().min(1).max(365).default(14),
  FFMPEG_PATH: z.string().optional().default(''),
  HEYGEN_API_KEY: z.string().optional().default(''),
  STUDIO_RENDER_TIMEOUT_SECONDS: z.coerce.number().int().positive().default(900),
  ANTHROPIC_API_KEY: z.string().optional().default(''),
  ANTHROPIC_MODEL: z.string().default('claude-sonnet-5-5'),

  // ---- WhatsApp (API oficial da Meta). Só funciona com o sistema num endereço HTTPS público. ----
  WHATSAPP_TOKEN: z.string().optional().default(''),
  WHATSAPP_PHONE_NUMBER_ID: z.string().optional().default(''),
  WHATSAPP_APP_SECRET: z.string().optional().default(''),
  WHATSAPP_VERIFY_TOKEN: z.string().optional().default(''),
  WHATSAPP_GRAPH_VERSION: z.string().regex(/^v\d+\.\d+$/, 'Use o formato v25.0').default('v25.0'),

  AI_TIMEOUT_SECONDS: z.coerce.number().positive().default(120),

  // ---- Backup ----
  // Pasta dos backups (relativa à pasta apps/api ou caminho absoluto).
  BACKUP_DIR: z.string().default('../../backups'),
  // Pasta extra para uma segunda cópia de cada backup (ex.: Google Drive). Vazio = sem cópia extra.
  BACKUP_COPY_DIR: z.string().optional().default(''),
  // Faz backup automático se o último tiver mais que isso (horas).
  BACKUP_INTERVAL_HOURS: z.coerce.number().positive().default(24),
  // Quantos backups automáticos manter (os mais antigos são apagados).
  BACKUP_KEEP: z.coerce.number().int().min(1).default(14),
  // Pasta do pg_dump/pg_restore. Vazio = procurar sozinho.
  PG_BIN_DIR: z.string().optional().default(''),

  // ---- Integrações (todas opcionais; vazias = integração desligada) ----
  // Hotmart: credenciais criadas em Hotmart > Ferramentas > Credenciais Developers.
  HOTMART_CLIENT_ID: z.string().optional().default(''),
  HOTMART_CLIENT_SECRET: z.string().optional().default(''),
  HOTMART_BASIC: z.string().optional().default(''),
  // Cloudflare: token com permissão de LEITURA do Cloudflare Pages + ID da conta.
  CLOUDFLARE_API_TOKEN: z.string().optional().default(''),
  BUFFER_API_KEY: z.string().optional().default(''),
  CLOUDFLARE_ACCOUNT_ID: z.string().optional().default(''),

  // ---- Site ----
  // Endereço público do site que o sistema copia e audita.
  SITE_URL: z.string().url().default('https://institutovet-site.pages.dev'),
});

export type AppConfig = z.infer<typeof schema>;

export function loadConfig(env: NodeJS.ProcessEnv = process.env): AppConfig {
  const parsed = schema.safeParse(env);
  if (!parsed.success) {
    const problems = parsed.error.issues
      .map((i) => `  - ${i.path.join('.')}: ${i.message}`)
      .join('\n');
    throw new Error(`Configuração inválida no .env:\n${problems}`);
  }
  return parsed.data;
}
