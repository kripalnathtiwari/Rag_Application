import { timedQuery, withTenantContext } from '../../database/pool.js';
import { retrievalDurationSeconds } from '../../config/metrics.js';
import { formatPgVector } from '../ingestion/ingestion.repository.js';
import { ALLOWED_FTS_LANGUAGES } from './retrieval.validation.js';
import type { RetrievedChunk, SearchFilters } from './retrieval.types.js';

interface RawChunkRow {
  chunk_id: string;
  document_id: string;
  document_title: string;
  original_filename: string;
  course_id: string | null;
  chunk_index: number;
  page_number: number | null;
  content: string;
  metadata: Record<string, unknown>;
  score: number;
}

export interface RetrievalRepository {
  semanticSearch(params: {
    filters: SearchFilters;
    queryEmbedding: number[];
    limit: number;
  }): Promise<RetrievedChunk[]>;
  keywordSearch(params: {
    filters: SearchFilters;
    query: string;
    language: string;
    limit: number;
  }): Promise<RetrievedChunk[]>;
}

function buildFilterClauses(filters: SearchFilters, startIdx: number): {
  clauses: string[];
  values: unknown[];
} {
  const clauses: string[] = ["d.status = 'COMPLETED'", 'dc.tenant_id = $1'];
  const values: unknown[] = [filters.tenantId];
  let idx = startIdx;

  if (filters.courseId) {
    clauses.push(`dc.course_id = $${idx++}`);
    values.push(filters.courseId);
  }
  if (filters.allowedCourseIds !== null) {
    clauses.push(`dc.course_id = ANY($${idx++}::text[])`);
    values.push(filters.allowedCourseIds);
  }
  if (filters.documentIds && filters.documentIds.length > 0) {
    clauses.push(`dc.document_id = ANY($${idx++}::uuid[])`);
    values.push(filters.documentIds);
  }

  return { clauses, values };
}

export function sanitizeFtsLanguage(language: string): string {
  const normalized = language.trim().toLowerCase();
  return (ALLOWED_FTS_LANGUAGES as readonly string[]).includes(normalized) ? normalized : 'english';
}

export class PostgresRetrievalRepository implements RetrievalRepository {
  async semanticSearch(params: {
    filters: SearchFilters;
    queryEmbedding: number[];
    limit: number;
  }): Promise<RetrievedChunk[]> {
    const start = process.hrtime.bigint();
    const vectorLiteral = formatPgVector(params.queryEmbedding);

    try {
      return await withTenantContext({ tenantId: params.filters.tenantId }, async (client) => {
        // Parameter $1 = tenantId, $2 = vectorLiteral, then dynamic filters, then limit
        const baseFilters = buildFilterClauses(params.filters, 3);
        const queryValues = [baseFilters.values[0], vectorLiteral, ...baseFilters.values.slice(1)];
        const limitParamIdx = queryValues.length + 1;
        queryValues.push(params.limit);

        const sql = `
          SELECT
            dc.id AS chunk_id,
            dc.document_id,
            d.title AS document_title,
            d.original_filename,
            dc.course_id,
            dc.chunk_index,
            dc.page_number,
            dc.content,
            dc.metadata,
            (1 - (dc.embedding <=> $2::vector))::float8 AS score
          FROM document_chunks dc
          INNER JOIN documents d
            ON d.id = dc.document_id AND d.tenant_id = dc.tenant_id
          WHERE ${baseFilters.clauses.join(' AND ')}
            AND dc.embedding IS NOT NULL
          ORDER BY dc.embedding <=> $2::vector ASC
          LIMIT $${limitParamIdx}
        `;

        const res = await timedQuery<RawChunkRow>(client, 'retrieval_semantic_search', sql, queryValues);
        return res.rows.map((row, idx) => ({
          chunkId: row.chunk_id,
          documentId: row.document_id,
          documentTitle: row.document_title,
          originalFilename: row.original_filename,
          courseId: row.course_id,
          chunkIndex: row.chunk_index,
          pageNumber: row.page_number,
          content: row.content,
          metadata: row.metadata ?? {},
          semanticScore: Number(row.score),
          semanticRank: idx + 1,
          finalScore: Number(row.score),
        }));
      });
    } finally {
      const durationSec = Number(process.hrtime.bigint() - start) / 1e9;
      retrievalDurationSeconds.observe({ stage: 'vector' }, durationSec);
    }
  }

  async keywordSearch(params: {
    filters: SearchFilters;
    query: string;
    language: string;
    limit: number;
  }): Promise<RetrievedChunk[]> {
    const start = process.hrtime.bigint();
    const safeLang = sanitizeFtsLanguage(params.language);

    try {
      return await withTenantContext({ tenantId: params.filters.tenantId }, async (client) => {
        // $1 = tenantId, $2 = safeLang, $3 = query string
        const baseFilters = buildFilterClauses(params.filters, 4);
        const queryValues = [baseFilters.values[0], safeLang, params.query, ...baseFilters.values.slice(1)];
        const limitParamIdx = queryValues.length + 1;
        queryValues.push(params.limit);

        const sql = `
          WITH ts_q AS (
            SELECT websearch_to_tsquery(($2::text)::regconfig, $3) AS q
          )
          SELECT
            dc.id AS chunk_id,
            dc.document_id,
            d.title AS document_title,
            d.original_filename,
            dc.course_id,
            dc.chunk_index,
            dc.page_number,
            dc.content,
            dc.metadata,
            ts_rank_cd(dc.fts, ts_q.q, 32)::float8 AS score
          FROM document_chunks dc
          INNER JOIN documents d
            ON d.id = dc.document_id AND d.tenant_id = dc.tenant_id
          CROSS JOIN ts_q
          WHERE ${baseFilters.clauses.join(' AND ')}
            AND dc.fts @@ ts_q.q
          ORDER BY score DESC, dc.chunk_index ASC
          LIMIT $${limitParamIdx}
        `;

        const res = await timedQuery<RawChunkRow>(client, 'retrieval_keyword_search', sql, queryValues);
        return res.rows.map((row, idx) => ({
          chunkId: row.chunk_id,
          documentId: row.document_id,
          documentTitle: row.document_title,
          originalFilename: row.original_filename,
          courseId: row.course_id,
          chunkIndex: row.chunk_index,
          pageNumber: row.page_number,
          content: row.content,
          metadata: row.metadata ?? {},
          keywordScore: Number(row.score),
          keywordRank: idx + 1,
          finalScore: Number(row.score),
        }));
      });
    } finally {
      const durationSec = Number(process.hrtime.bigint() - start) / 1e9;
      retrievalDurationSeconds.observe({ stage: 'keyword' }, durationSec);
    }
  }
}
