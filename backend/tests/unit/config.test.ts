import { describe, expect, it, beforeEach, afterEach } from 'vitest';
import request from 'supertest';
import { parseEnv, resetEnvCache } from '../../src/config/env.js';
import { parseTenantAndDocumentFromStorageKey } from '../../src/modules/storage/postgresStorage.service.js';
import { createApp } from '../../src/app.js';

const validBaseEnv: Record<string, string> = {
  NODE_ENV: 'test',
  PORT: '3000',
  LOG_LEVEL: 'silent',
  DATABASE_URL: 'postgresql://postgres:postgres@localhost:5432/hybrid_rag',
  DB_SSL: 'false',
  DB_POOL_MAX: '20',
  REDIS_URL: 'redis://localhost:6379',
  OPENAI_API_KEY: 'sk-test-key',
  OPENAI_CHAT_MODEL: 'gpt-4.1-mini',
  OPENAI_EMBEDDING_MODEL: 'text-embedding-3-small',
  EMBEDDING_DIMENSIONS: '1536',
  JWT_SECRET: 'super-secret-jwt-key-at-least-32-chars-long',
  CORS_ORIGIN: 'http://localhost:5173',
  MAX_UPLOAD_MB: '25',
  CHUNK_SIZE_TOKENS: '800',
  CHUNK_OVERLAP_TOKENS: '120',
  RETRIEVAL_CANDIDATES: '30',
  RETRIEVAL_TOP_K: '8',
  RRF_K: '60',
  RERANKING_ENABLED: 'false',
  RERANKING_PROVIDER: 'none',
  R2_ACCOUNT_ID: 'acct-id',
  R2_ACCESS_KEY_ID: 'access-key',
  R2_SECRET_ACCESS_KEY: 'secret-key',
  R2_BUCKET: 'test-bucket',
  R2_ENDPOINT: 'https://acct-id.r2.cloudflarestorage.com',
};

describe('Phase 1: Environment Configuration & App Skeleton', () => {
  const originalEnv = { ...process.env };

  beforeEach(() => {
    resetEnvCache();
    Object.assign(process.env, validBaseEnv);
  });

  afterEach(() => {
    process.env = { ...originalEnv };
    resetEnvCache();
  });

  it('parses valid environment configuration with defaults', () => {
    const parsed = parseEnv(validBaseEnv);
    expect(parsed.PORT).toBe(3000);
    expect(parsed.EMBEDDING_DIMENSIONS).toBe(1536);
    expect(parsed.CHUNK_SIZE_TOKENS).toBe(800);
    expect(parsed.CHUNK_OVERLAP_TOKENS).toBe(120);
    expect(parsed.RRF_K).toBe(60);
    expect(parsed.RERANKING_ENABLED).toBe(false);
  });

  it('rejects chunk overlap >= chunk size', () => {
    expect(() =>
      parseEnv({
        ...validBaseEnv,
        CHUNK_SIZE_TOKENS: '500',
        CHUNK_OVERLAP_TOKENS: '500',
      }),
    ).toThrow(/CHUNK_OVERLAP_TOKENS must be smaller than CHUNK_SIZE_TOKENS/);
  });

  it('rejects weak JWT_SECRET', () => {
    expect(() =>
      parseEnv({
        ...validBaseEnv,
        JWT_SECRET: 'short',
      }),
    ).toThrow(/JWT_SECRET/);
  });

  it('defaults STORAGE_PROVIDER to postgres without requiring R2 keys, and enforces R2 keys when STORAGE_PROVIDER=r2', () => {
    const withoutR2 = { ...validBaseEnv };
    delete withoutR2.R2_ACCOUNT_ID;
    delete withoutR2.R2_ACCESS_KEY_ID;
    delete withoutR2.R2_SECRET_ACCESS_KEY;
    delete withoutR2.R2_BUCKET;
    delete withoutR2.R2_ENDPOINT;

    const pgEnv = parseEnv(withoutR2);
    expect(pgEnv.STORAGE_PROVIDER).toBe('postgres');

    expect(() => parseEnv({ ...withoutR2, STORAGE_PROVIDER: 'r2' })).toThrow(/R2_ACCOUNT_ID is required/);

    const parsedKey = parseTenantAndDocumentFromStorageKey(
      'tenants/11111111-1111-4111-8111-111111111111/documents/22222222-2222-4222-8222-222222222222/notes.pdf',
    );
    expect(parsedKey).toEqual({
      tenantId: '11111111-1111-4111-8111-111111111111',
      documentId: '22222222-2222-4222-8222-222222222222',
    });
  });

  it('responds on /health, /ready, and /metrics', async () => {
    const app = createApp();
    const healthRes = await request(app).get('/health');
    expect(healthRes.status).toBe(200);
    expect(healthRes.body.success).toBe(true);
    expect(healthRes.body.data.status).toBe('ok');

    const readyRes = await request(app).get('/ready');
    expect(readyRes.status).toBe(200);
    expect(readyRes.body.data.status).toBe('ready');

    const metricsRes = await request(app).get('/metrics');
    expect(metricsRes.status).toBe(200);
    expect(metricsRes.text).toContain('hybrid_rag_');
  });
});
