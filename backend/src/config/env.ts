import 'dotenv/config';
import { z } from 'zod';

const booleanStringSchema = z
  .enum(['true', 'false', '1', '0'])
  .transform((val) => val === 'true' || val === '1');

export const envSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  PORT: z.coerce.number().int().min(1).max(65535).default(3000),
  LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent']).default('info'),
  REQUEST_TIMEOUT_MS: z.coerce.number().int().min(1000).max(300000).default(30000),

  DATABASE_URL: z.string().min(1, 'DATABASE_URL is required'),
  DB_SSL: booleanStringSchema.default('false'),
  DB_POOL_MAX: z.coerce.number().int().min(1).max(200).default(20),

  REDIS_URL: z.string().min(1, 'REDIS_URL is required'),

  OPENAI_API_KEY: z.string().min(1, 'OPENAI_API_KEY is required'),
  OPENAI_CHAT_MODEL: z.string().min(1).default('gpt-4.1-mini'),
  OPENAI_EMBEDDING_MODEL: z.string().min(1).default('text-embedding-3-small'),
  EMBEDDING_DIMENSIONS: z.coerce.number().int().min(1).max(3072).default(1536),
  OPENAI_MAX_CONCURRENCY: z.coerce.number().int().min(1).max(100).default(5),
  OPENAI_MAX_OUTPUT_TOKENS: z.coerce.number().int().min(64).max(16384).default(1500),
  MAX_CONTEXT_TOKENS: z.coerce.number().int().min(500).max(128000).default(8000),

  JWT_SECRET: z.string().min(32, 'JWT_SECRET must be at least 32 characters'),
  JWT_REFRESH_SECRET: z.string().min(32, 'JWT_REFRESH_SECRET must be at least 32 characters').optional(),
  JWT_ACCESS_EXPIRES_IN: z.string().min(1).default('15m'),
  JWT_REFRESH_EXPIRES_IN: z.string().min(1).default('7d'),
  CORS_ORIGIN: z.string().min(1).default('http://localhost:5173'),
  RATE_LIMIT_WINDOW_MS: z.coerce.number().int().min(1000).default(60000),
  RATE_LIMIT_MAX: z.coerce.number().int().min(1).default(120),

  MAX_UPLOAD_MB: z.coerce.number().min(1).max(200).default(25),
  CHUNK_SIZE_TOKENS: z.coerce.number().int().min(100).max(4000).default(800),
  CHUNK_OVERLAP_TOKENS: z.coerce.number().int().min(0).max(1000).default(120),
  WORKER_CONCURRENCY: z.coerce.number().int().min(1).max(50).default(4),
  FTS_LANGUAGE: z.string().min(1).default('english'),
  OCR_PROVIDER: z.enum(['none', 'tesseract', 'external']).default('none'),

  RETRIEVAL_CANDIDATES: z.coerce.number().int().min(1).max(200).default(30),
  RETRIEVAL_TOP_K: z.coerce.number().int().min(1).max(50).default(8),
  RRF_K: z.coerce.number().int().min(1).max(1000).default(60),

  RERANKING_ENABLED: booleanStringSchema.default('false'),
  RERANKING_PROVIDER: z.enum(['none', 'openai', 'cohere', 'cross-encoder']).default('none'),
  RERANKING_API_KEY: z.string().optional(),

  STORAGE_PROVIDER: z.enum(['postgres', 'r2']).default('postgres'),
  R2_ACCOUNT_ID: z.string().optional(),
  R2_ACCESS_KEY_ID: z.string().optional(),
  R2_SECRET_ACCESS_KEY: z.string().optional(),
  R2_BUCKET: z.string().optional(),
  R2_ENDPOINT: z.string().url('R2_ENDPOINT must be a valid URL').optional(),
});

export type Env = z.infer<typeof envSchema>;

export function parseEnv(rawEnv: Record<string, string | undefined>): Env {
  const result = envSchema.safeParse(rawEnv);
  if (!result.success) {
    const formatted = result.error.issues
      .map((issue) => `${issue.path.join('.')}: ${issue.message}`)
      .join('; ');
    throw new Error(`Invalid environment configuration: ${formatted}`);
  }
  const env = result.data;
  if (env.CHUNK_OVERLAP_TOKENS >= env.CHUNK_SIZE_TOKENS) {
    throw new Error('Invalid environment configuration: CHUNK_OVERLAP_TOKENS must be smaller than CHUNK_SIZE_TOKENS');
  }
  if (env.STORAGE_PROVIDER === 'r2') {
    for (const key of ['R2_ACCOUNT_ID', 'R2_ACCESS_KEY_ID', 'R2_SECRET_ACCESS_KEY', 'R2_BUCKET', 'R2_ENDPOINT'] as const) {
      if (!env[key]) {
        throw new Error(`Invalid environment configuration: ${key} is required when STORAGE_PROVIDER=r2`);
      }
    }
  }
  return env;
}

let cachedEnv: Env | null = null;

export function getEnv(): Env {
  if (!cachedEnv) {
    cachedEnv = parseEnv(process.env);
  }
  return cachedEnv;
}

export function resetEnvCache(): void {
  cachedEnv = null;
}
