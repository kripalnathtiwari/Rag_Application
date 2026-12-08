import { describe, expect, it, beforeEach, vi } from 'vitest';
import { resetEnvCache } from '../../src/config/env.js';
import { OpenAIEmbeddingService, validateEmbeddingVector } from '../../src/modules/embeddings/embeddings.service.js';

describe('Phase 6: OpenAI Embedding Generation & Validation', () => {
  beforeEach(() => {
    Object.assign(process.env, {
      NODE_ENV: 'test',
      LOG_LEVEL: 'silent',
      DATABASE_URL: 'postgresql://postgres:postgres@localhost:5432/hybrid_rag',
      REDIS_URL: 'redis://localhost:6379',
      OPENAI_API_KEY: 'sk-test-key',
      OPENAI_EMBEDDING_MODEL: 'text-embedding-3-small',
      EMBEDDING_DIMENSIONS: '1536',
      JWT_SECRET: 'test-jwt-secret-key-with-at-least-32-chars',
      R2_ACCOUNT_ID: 'acct',
      R2_ACCESS_KEY_ID: 'key',
      R2_SECRET_ACCESS_KEY: 'secret',
      R2_BUCKET: 'bucket',
      R2_ENDPOINT: 'https://acct.r2.cloudflarestorage.com',
    });
    resetEnvCache();
  });

  it('validates embedding vector length and finite numeric values', () => {
    const valid = new Array(1536).fill(0.01);
    expect(validateEmbeddingVector(valid, 1536)).toHaveLength(1536);

    expect(() => validateEmbeddingVector([0.1, 0.2], 1536)).toThrow(/Invalid embedding dimensions/);
    expect(() => validateEmbeddingVector([0.1, Number.NaN, 0.3], 3)).toThrow(/non-finite/);
  });

  it('batches embedding requests and retries transient 429 rate-limit errors', async () => {
    const createMock = vi
      .fn()
      .mockRejectedValueOnce({ status: 429, headers: { 'retry-after': '0' } })
      .mockResolvedValueOnce({
        data: [
          { index: 1, embedding: new Array(1536).fill(0.2) },
          { index: 0, embedding: new Array(1536).fill(0.1) },
        ],
        usage: { total_tokens: 12 },
      });

    const service = new OpenAIEmbeddingService({
      client: { embeddings: { create: createMock } as unknown as never },
      model: 'text-embedding-3-small',
      dimensions: 1536,
      maxConcurrency: 2,
    });

    const result = await service.embedTexts(['first chunk', 'second chunk']);
    expect(createMock).toHaveBeenCalledTimes(2);
    // Ensures index sorting preserves original order
    expect(result.embeddings[0]![0]).toBe(0.1);
    expect(result.embeddings[1]![0]).toBe(0.2);
    expect(result.totalTokens).toBe(12);
    expect(result.dimensions).toBe(1536);
  });

  it('rejects empty query embeddings', async () => {
    const service = new OpenAIEmbeddingService({
      client: { embeddings: { create: vi.fn() } as unknown as never },
    });
    await expect(service.embedQuery('   ')).rejects.toThrow(/cannot be empty/);
  });
});
