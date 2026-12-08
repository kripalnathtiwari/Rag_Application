import { describe, expect, it, beforeEach, vi } from 'vitest';
import { resetEnvCache } from '../../src/config/env.js';
import { computeReciprocalRankFusion } from '../../src/modules/retrieval/rrf.js';
import { HybridRetrievalService } from '../../src/modules/retrieval/retrieval.service.js';
import { NoopRerankerProvider, type RerankerProvider } from '../../src/modules/reranking/reranking.service.js';
import type { RetrievedChunk } from '../../src/modules/retrieval/retrieval.types.js';

function makeChunk(id: string, overrides: Partial<RetrievedChunk> = {}): RetrievedChunk {
  return {
    chunkId: id,
    documentId: 'doc-1',
    documentTitle: 'DSA Notes',
    originalFilename: 'DSA Notes.pdf',
    courseId: 'cs-101',
    chunkIndex: 0,
    pageNumber: 24,
    content: `Chunk ${id} content`,
    metadata: {},
    finalScore: 0,
    ...overrides,
  };
}

describe('Phases 8-11: RRF Hybrid Retrieval & Optional Reranking', () => {
  beforeEach(() => {
    Object.assign(process.env, {
      NODE_ENV: 'test',
      LOG_LEVEL: 'silent',
      DATABASE_URL: 'postgresql://postgres:postgres@localhost:5432/hybrid_rag',
      REDIS_URL: 'redis://localhost:6379',
      OPENAI_API_KEY: 'sk-test-key',
      JWT_SECRET: 'test-jwt-secret-key-with-at-least-32-chars',
      R2_ACCOUNT_ID: 'acct',
      R2_ACCESS_KEY_ID: 'key',
      R2_SECRET_ACCESS_KEY: 'secret',
      R2_BUCKET: 'bucket',
      R2_ENDPOINT: 'https://acct.r2.cloudflarestorage.com',
      RRF_K: '60',
      RETRIEVAL_CANDIDATES: '30',
      RETRIEVAL_TOP_K: '8',
      RERANKING_ENABLED: 'false',
    });
    resetEnvCache();
  });

  it('computes exact RRF scores, merges duplicates, and ranks shared hits highest', () => {
    const semantic = [
      makeChunk('c1', { semanticScore: 0.92, semanticRank: 1 }),
      makeChunk('c2', { semanticScore: 0.88, semanticRank: 2 }),
      makeChunk('c3', { semanticScore: 0.81, semanticRank: 3 }),
    ];
    const keyword = [
      makeChunk('c2', { keywordScore: 0.75, keywordRank: 1 }),
      makeChunk('c4', { keywordScore: 0.65, keywordRank: 2 }),
      makeChunk('c1', { keywordScore: 0.50, keywordRank: 3 }),
    ];

    const fused = computeReciprocalRankFusion({
      semanticResults: semantic,
      keywordResults: keyword,
      k: 60,
      topK: 4,
    });

    expect(fused.map((c) => c.chunkId)).toEqual(['c2', 'c1', 'c4', 'c3']);
    // c2: 1/(60+2) + 1/(60+1)
    expect(fused[0]!.rrfScore).toBeCloseTo(1 / 62 + 1 / 61, 10);
    // c1: 1/(60+1) + 1/(60+3)
    expect(fused[1]!.rrfScore).toBeCloseTo(1 / 61 + 1 / 63, 10);
    // Preserves both rank contributions
    expect(fused[0]!.semanticRank).toBe(2);
    expect(fused[0]!.keywordRank).toBe(1);
  });

  it('executes hybrid search with Noop reranker when reranking is disabled', async () => {
    const repo = {
      semanticSearch: vi.fn().mockResolvedValue([makeChunk('c1', { semanticScore: 0.9, semanticRank: 1 })]),
      keywordSearch: vi.fn().mockResolvedValue([makeChunk('c2', { keywordScore: 0.8, keywordRank: 1 })]),
    };
    const embeddings = { embedQuery: vi.fn().mockResolvedValue(new Array(1536).fill(0.1)) };
    const authRepo = { getUserCourseIds: vi.fn().mockResolvedValue([]) };

    const service = new HybridRetrievalService(repo, embeddings, new NoopRerankerProvider(), authRepo);
    const res = await service.hybridSearch(
      { userId: 'u1', tenantId: 't1', email: 'u@acme.com', role: 'member' },
      { query: 'binary search' },
    );

    expect(res.reranked).toBe(false);
    expect(res.rerankerProvider).toBe('none');
    expect(res.chunks).toHaveLength(2);
  });

  it('invokes configurable reranker when enabled and respects course permissions', async () => {
    const repo = {
      semanticSearch: vi.fn().mockResolvedValue([
        makeChunk('c1', { semanticScore: 0.9, semanticRank: 1 }),
        makeChunk('c2', { semanticScore: 0.8, semanticRank: 2 }),
      ]),
      keywordSearch: vi.fn().mockResolvedValue([]),
    };
    const embeddings = { embedQuery: vi.fn().mockResolvedValue(new Array(1536).fill(0.1)) };
    const authRepo = { getUserCourseIds: vi.fn().mockResolvedValue(['cs-101']) };
    const mockReranker: RerankerProvider = {
      name: 'mock-cross-encoder',
      rerank: vi.fn().mockImplementation(async (_q, candidates) => [
        { ...candidates[1]!, rerankScore: 0.99, finalScore: 0.99 },
        { ...candidates[0]!, rerankScore: 0.4, finalScore: 0.4 },
      ]),
    };

    const service = new HybridRetrievalService(repo, embeddings, mockReranker, authRepo);
    const res = await service.hybridSearch(
      { userId: 'u1', tenantId: 't1', email: 'u@acme.com', role: 'member' },
      { query: 'binary search', courseId: 'cs-101', rerank: true },
    );

    expect(res.reranked).toBe(true);
    expect(res.rerankerProvider).toBe('mock-cross-encoder');
    expect(res.chunks[0]!.chunkId).toBe('c2');

    // Disallowed course raises ForbiddenError
    await expect(
      service.hybridSearch(
        { userId: 'u1', tenantId: 't1', email: 'u@acme.com', role: 'member' },
        { query: 'binary search', courseId: 'cs-999' },
      ),
    ).rejects.toThrow(/Access denied/);
  });
});
