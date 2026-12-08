import { getEnv } from '../../config/env.js';
import { getLogger } from '../../config/logger.js';
import { resolveCourseAccess } from '../../middleware/authorize.js';
import type { AuthenticatedUser } from '../../types/common.js';
import type { AuthRepository } from '../auth/auth.repository.js';
import type { EmbeddingProvider } from '../embeddings/embeddings.types.js';
import type { RerankerProvider } from '../reranking/reranking.service.js';
import type { RetrievalRepository } from './retrieval.repository.js';
import type { HybridSearchResult, RetrievedChunk, SearchFilters } from './retrieval.types.js';
import type { SearchRequestInput } from './retrieval.validation.js';
import { computeReciprocalRankFusion } from './rrf.js';

export class HybridRetrievalService {
  constructor(
    private readonly repo: RetrievalRepository,
    private readonly embeddings: Pick<EmbeddingProvider, 'embedQuery'>,
    private readonly reranker: RerankerProvider,
    private readonly authRepo: Pick<AuthRepository, 'getUserCourseIds'>,
  ) {}

  async semanticSearch(user: AuthenticatedUser, input: SearchRequestInput): Promise<{
    chunks: RetrievedChunk[];
    timingMs: number;
  }> {
    const start = process.hrtime.bigint();
    const env = getEnv();
    const filters = await this.buildFilters(user, input);
    const limit = input.topK ?? env.RETRIEVAL_TOP_K;

    const queryEmbedding = await this.embeddings.embedQuery(input.query);
    const chunks = await this.repo.semanticSearch({
      filters,
      queryEmbedding,
      limit,
    });

    return {
      chunks,
      timingMs: Math.round(Number(process.hrtime.bigint() - start) / 1e6),
    };
  }

  async keywordSearch(user: AuthenticatedUser, input: SearchRequestInput): Promise<{
    chunks: RetrievedChunk[];
    timingMs: number;
  }> {
    const start = process.hrtime.bigint();
    const env = getEnv();
    const filters = await this.buildFilters(user, input);
    const limit = input.topK ?? env.RETRIEVAL_TOP_K;
    const language = input.language ?? env.FTS_LANGUAGE;

    const chunks = await this.repo.keywordSearch({
      filters,
      query: input.query,
      language,
      limit,
    });

    return {
      chunks,
      timingMs: Math.round(Number(process.hrtime.bigint() - start) / 1e6),
    };
  }

  async hybridSearch(user: AuthenticatedUser, input: SearchRequestInput): Promise<HybridSearchResult> {
    const totalStart = process.hrtime.bigint();
    const env = getEnv();
    const logger = getLogger();

    const filters = await this.buildFilters(user, input);
    const candidateLimit = input.candidates ?? env.RETRIEVAL_CANDIDATES;
    const topK = input.topK ?? env.RETRIEVAL_TOP_K;
    const rrfK = input.rrfK ?? env.RRF_K;
    const language = input.language ?? env.FTS_LANGUAGE;
    const shouldRerank = (input.rerank ?? env.RERANKING_ENABLED) && this.reranker.name !== 'none';

    // Step 1: Embed query
    const embedStart = process.hrtime.bigint();
    const queryEmbedding = await this.embeddings.embedQuery(input.query);
    const embeddingMs = Number(process.hrtime.bigint() - embedStart) / 1e6;

    // Step 2: Independent Semantic & Keyword candidate retrieval in parallel
    let semanticMs = 0;
    let keywordMs = 0;

    const [semanticResults, keywordResults] = await Promise.all([
      (async () => {
        const s = process.hrtime.bigint();
        const res = await this.repo.semanticSearch({
          filters,
          queryEmbedding,
          limit: candidateLimit,
        });
        semanticMs = Number(process.hrtime.bigint() - s) / 1e6;
        return res;
      })(),
      (async () => {
        const s = process.hrtime.bigint();
        const res = await this.repo.keywordSearch({
          filters,
          query: input.query,
          language,
          limit: candidateLimit,
        });
        keywordMs = Number(process.hrtime.bigint() - s) / 1e6;
        return res;
      })(),
    ]);

    // Step 3: Reciprocal Rank Fusion
    const rrfStart = process.hrtime.bigint();
    const rrfPoolLimit = shouldRerank ? Math.max(topK * 2, Math.min(candidateLimit, 20)) : topK;
    const fused = computeReciprocalRankFusion({
      semanticResults,
      keywordResults,
      k: rrfK,
      topK: rrfPoolLimit,
    });
    const rrfMs = Number(process.hrtime.bigint() - rrfStart) / 1e6;

    // Step 4: Optional Reranking
    let finalChunks = fused.slice(0, topK);
    let rerankMs = 0;

    if (shouldRerank && fused.length > 0) {
      const rerankStart = process.hrtime.bigint();
      finalChunks = await this.reranker.rerank(input.query, fused, topK);
      rerankMs = Number(process.hrtime.bigint() - rerankStart) / 1e6;
    }

    const totalMs = Number(process.hrtime.bigint() - totalStart) / 1e6;

    logger.info(
      {
        tenantId: user.tenantId,
        semanticCount: semanticResults.length,
        keywordCount: keywordResults.length,
        fusedCount: fused.length,
        returnedCount: finalChunks.length,
        reranked: shouldRerank,
        rerankerProvider: shouldRerank ? this.reranker.name : 'none',
        timingsMs: {
          embeddingMs: Math.round(embeddingMs),
          semanticMs: Math.round(semanticMs),
          keywordMs: Math.round(keywordMs),
          rrfMs: Math.round(rrfMs),
          rerankMs: Math.round(rerankMs),
          totalMs: Math.round(totalMs),
        },
      },
      'Hybrid search executed',
    );

    return {
      chunks: finalChunks,
      timings: {
        embeddingMs: Math.round(embeddingMs),
        semanticMs: Math.round(semanticMs),
        keywordMs: Math.round(keywordMs),
        rrfMs: Math.round(rrfMs),
        rerankMs: Math.round(rerankMs),
        totalMs: Math.round(totalMs),
      },
      reranked: shouldRerank,
      rerankerProvider: shouldRerank ? this.reranker.name : 'none',
    };
  }

  private async buildFilters(user: AuthenticatedUser, input: SearchRequestInput): Promise<SearchFilters> {
    const decision = await resolveCourseAccess(this.authRepo, user, input.courseId);
    return {
      tenantId: user.tenantId,
      courseId: input.courseId,
      documentIds: input.documentIds,
      allowedCourseIds: decision.allowedCourseIds,
      language: input.language,
    };
  }
}
