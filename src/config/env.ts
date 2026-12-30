import 'dotenv/config';
import { z } from 'zod';

const booleanStringSchema = z
  .union([z.boolean(), z.string()])
  .transform((val) => {
    if (typeof val === 'boolean') return val;
    const normalized = val.trim().toLowerCase();
    return normalized === 'true' || normalized === '1' || normalized === 'yes';
  });

const envSchema = z.object({
  BOT_TOKEN: z.string().min(10, 'BOT_TOKEN majburiy (@BotFather dan olinadi)'),
  ADMIN_IDS: z
    .string()
    .min(1, 'ADMIN_IDS majburiy (kamida bitta Telegram user ID)')
    .transform((val) =>
      val
        .split(',')
        .map((item) => item.trim())
        .filter(Boolean)
        .map((item) => {
          const num = Number(item);
          if (!Number.isInteger(num) || num <= 0) {
            throw new Error(`Noto'g'ri ADMIN_IDS qiymati: ${item}`);
          }
          return num;
        })
    )
    .refine((ids) => ids.length > 0, 'Kamida bitta ruxsat etilgan ADMIN_ID kerak'),
  CAMERAS_CONFIG_PATH: z.string().default('./cameras.json'),
  CAPTURES_DIR: z.string().default('./captures'),
  DATA_DIR: z.string().default('./data'),
  FFMPEG_PATH: z.string().default('ffmpeg'),
  LOG_LEVEL: z.enum(['debug', 'info', 'warn', 'error']).default('info'),
  SNAPSHOT_TIMEOUT_MS: z.coerce.number().int().min(2000).max(60000).default(15000),
  HEALTH_CHECK_INTERVAL_SEC: z.coerce.number().int().min(0).max(3600).default(60),
  MOTION_COOLDOWN_SEC: z.coerce.number().int().min(3).max(3600).default(30),
  MOTION_PIXEL_THRESHOLD: z.coerce.number().int().min(5).max(200).default(25),
  MOTION_AREA_PERCENT: z.coerce.number().min(0.1).max(100).default(1.5),
  MOTION_CLIP_DURATION_SEC: z.coerce.number().int().min(0).max(120).default(10),
  ANPR_ENABLED: booleanStringSchema.default(true),
  ANPR_PROVIDER: z.enum(['auto', 'local', 'platerecognizer']).default('auto'),
  PLATE_RECOGNIZER_TOKEN: z.string().optional(),
});

export type AppConfig = z.infer<typeof envSchema>;

export function loadEnvConfig(rawEnv: NodeJS.ProcessEnv = process.env): AppConfig {
  const result = envSchema.safeParse(rawEnv);
  if (!result.success) {
    const details = result.error.issues
      .map((issue) => `  - ${issue.path.join('.')}: ${issue.message}`)
      .join('\n');
    throw new Error(`Muhit o'zgaruvchilari (.env) xato:\n${details}`);
  }
  return result.data;
}
