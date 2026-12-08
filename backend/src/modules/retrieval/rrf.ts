import { retrievalDurationSeconds } from '../../config/metrics.js';
import type { RetrievedChunk } from './retrieval.types.js';

/**
 * Combines semantic and keyword ranked lists using Reciprocal Rank Fusion:
 *   RRF(d) = sum_{r in rankings} 1 / (k + rank_r(d))
 * where rank_r(d) is 1-based.
 */
export function computeReciprocalRankFusion(params: {
  semanticResults: RetrievedChunk[];
  keywordResults: RetrievedChunk[];
  k: number;
  topK: number;
}): RetrievedChunk[] {
  const start = process.hrtime.bigint();
  const k = Math.max(1, params.k);
  const merged = new Map<string, RetrievedChunk>();

  params.semanticResults.forEach((item, index) => {
    const rank = item.semanticRank ?? index + 1;
    const rrfContribution = 1 / (k + rank);
    const existing = merged.get(item.chunkId);
    if (existing) {
      existing.semanticRank = rank;
      existing.semanticScore = item.semanticScore;
      existing.rrfScore = (existing.rrfScore ?? 0) + rrfContribution;
      existing.finalScore = existing.rrfScore;
    } else {
      merged.set(item.chunkId, {
        ...item,
        semanticRank: rank,
        rrfScore: rrfContribution,
        finalScore: rrfContribution,
      });
    }
  });

  params.keywordResults.forEach((item, index) => {
    const rank = item.keywordRank ?? index + 1;
    const rrfContribution = 1 / (k + rank);
    const existing = merged.get(item.chunkId);
    if (existing) {
      existing.keywordRank = rank;
      existing.keywordScore = item.keywordScore;
      existing.rrfScore = (existing.rrfScore ?? 0) + rrfContribution;
      existing.finalScore = existing.rrfScore;
    } else {
      merged.set(item.chunkId, {
        ...item,
        keywordRank: rank,
        rrfScore: rrfContribution,
        finalScore: rrfContribution,
      });
    }
  });

  const sorted = [...merged.values()].sort((a, b) => {
    const diff = (b.rrfScore ?? 0) - (a.rrfScore ?? 0);
    if (Math.abs(diff) > 1e-12) return diff;
    // Tie-breaker: chunks found by both retrievers or higher semantic rank come first
    const aBoth = a.semanticRank && a.keywordRank ? 1 : 0;
    const bBoth = b.semanticRank && b.keywordRank ? 1 : 0;
    if (aBoth !== bBoth) return bBoth - aBoth;
    return (a.semanticRank ?? Number.MAX_SAFE_INTEGER) - (b.semanticRank ?? Number.MAX_SAFE_INTEGER);
  });

  const durationSec = Number(process.hrtime.bigint() - start) / 1e9;
  retrievalDurationSeconds.observe({ stage: 'rrf' }, durationSec);

  return sorted.slice(0, params.topK);
}
