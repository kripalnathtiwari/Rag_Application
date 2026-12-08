export interface SearchFilters {
  tenantId: string;
  courseId?: string;
  documentIds?: string[];
  allowedCourseIds: string[] | null;
  language?: string;
}

export interface RetrievedChunk {
  chunkId: string;
  documentId: string;
  documentTitle: string;
  originalFilename: string;
  courseId: string | null;
  chunkIndex: number;
  pageNumber: number | null;
  content: string;
  metadata: Record<string, unknown>;
  semanticScore?: number;
  semanticRank?: number;
  keywordScore?: number;
  keywordRank?: number;
  rrfScore?: number;
  rerankScore?: number;
  finalScore: number;
}

export interface HybridSearchTimings {
  embeddingMs: number;
  semanticMs: number;
  keywordMs: number;
  rrfMs: number;
  rerankMs: number;
  totalMs: number;
}

export interface HybridSearchResult {
  chunks: RetrievedChunk[];
  timings: HybridSearchTimings;
  reranked: boolean;
  rerankerProvider: string;
}
