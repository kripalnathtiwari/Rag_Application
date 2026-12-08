import { timedQuery, withTenantContext } from '../../database/pool.js';
import type { DocumentRecord } from '../documents/documents.types.js';
import type { DocumentChunkDraft } from '../ingestion/ingestion.types.js';

export interface ChunkEmbeddingCacheEntry {
  content_sha256: string;
  embedding_model: string;
  embedding_text: string;
}

export interface IngestionRepository {
  markProcessing(tenantId: string, documentId: string): Promise<DocumentRecord | null>;
  getExistingChunkEmbeddings(tenantId: string, documentId: string): Promise<Map<string, string>>;
  saveChunksAndComplete(params: {
    tenantId: string;
    documentId: string;
    chunks: Array<DocumentChunkDraft & { embeddingVectorSql: string; embeddingModel: string }>;
    embeddingModel: string;
    embeddingDimensions: number;
    ftsLanguage: string;
  }): Promise<void>;
  markFailed(tenantId: string, documentId: string, errorMessage: string): Promise<void>;
}

export function formatPgVector(vector: number[]): string {
  return `[${vector.join(',')}]`;
}

export class PostgresIngestionRepository implements IngestionRepository {
  async markProcessing(tenantId: string, documentId: string): Promise<DocumentRecord | null> {
    return withTenantContext({ tenantId }, async (client) => {
      const res = await timedQuery<DocumentRecord>(
        client,
        'ingestion_mark_processing',
        `UPDATE documents
         SET status = 'PROCESSING',
             error_message = NULL
         WHERE tenant_id = $1 AND id = $2
         RETURNING *`,
        [tenantId, documentId],
      );
      return res.rows[0] ?? null;
    });
  }

  async getExistingChunkEmbeddings(tenantId: string, documentId: string): Promise<Map<string, string>> {
    return withTenantContext({ tenantId }, async (client) => {
      const res = await timedQuery<ChunkEmbeddingCacheEntry>(
        client,
        'ingestion_fetch_cached_embeddings',
        `SELECT content_sha256, embedding_model, embedding::text AS embedding_text
         FROM document_chunks
         WHERE tenant_id = $1 AND document_id = $2 AND embedding IS NOT NULL`,
        [tenantId, documentId],
      );
      const map = new Map<string, string>();
      for (const row of res.rows) {
        map.set(`${row.embedding_model}:${row.content_sha256}`, row.embedding_text);
      }
      return map;
    });
  }

  async saveChunksAndComplete(params: {
    tenantId: string;
    documentId: string;
    chunks: Array<DocumentChunkDraft & { embeddingVectorSql: string; embeddingModel: string }>;
    embeddingModel: string;
    embeddingDimensions: number;
    ftsLanguage: string;
  }): Promise<void> {
    await withTenantContext({ tenantId: params.tenantId }, async (client) => {
      await timedQuery(
        client,
        'ingestion_delete_old_chunks',
        `DELETE FROM document_chunks WHERE tenant_id = $1 AND document_id = $2`,
        [params.tenantId, params.documentId],
      );

      // Insert in bounded batches of 50 chunks to keep query parameters bounded
      const batchSize = 50;
      for (let i = 0; i < params.chunks.length; i += batchSize) {
        const batch = params.chunks.slice(i, i + batchSize);
        const values: unknown[] = [];
        const placeholders: string[] = [];

        batch.forEach((chunk, idx) => {
          const base = idx * 11;
          placeholders.push(
            `($${base + 1}, $${base + 2}, $${base + 3}, $${base + 4}, $${base + 5}, $${base + 6}, $${base + 7}::vector, $${base + 8}, $${base + 9}::text, to_tsvector(($${base + 9}::text)::regconfig, $${base + 5}), $${base + 10}, $${base + 11}::jsonb)`,
          );
          values.push(
            params.tenantId,
            params.documentId,
            chunk.courseId,
            chunk.chunkIndex,
            chunk.content,
            chunk.contentSha256,
            chunk.embeddingVectorSql,
            chunk.embeddingModel,
            params.ftsLanguage,
            chunk.pageNumber,
            JSON.stringify(chunk.metadata),
          );
        });

        await timedQuery(
          client,
          'ingestion_insert_chunks_batch',
          `INSERT INTO document_chunks (
             tenant_id, document_id, course_id, chunk_index, content, content_sha256,
             embedding, embedding_model, fts_language, fts, page_number, metadata
           ) VALUES ${placeholders.join(', ')}`,
          values,
        );
      }

      await timedQuery(
        client,
        'ingestion_mark_completed',
        `UPDATE documents
         SET status = 'COMPLETED',
             error_message = NULL,
             chunk_count = $3,
             embedding_model = $4,
             embedding_dimensions = $5,
             processed_at = now()
         WHERE tenant_id = $1 AND id = $2`,
        [
          params.tenantId,
          params.documentId,
          params.chunks.length,
          params.embeddingModel,
          params.embeddingDimensions,
        ],
      );
    });
  }

  async markFailed(tenantId: string, documentId: string, errorMessage: string): Promise<void> {
    await withTenantContext({ tenantId }, async (client) => {
      await timedQuery(
        client,
        'ingestion_mark_failed',
        `UPDATE documents
         SET status = 'FAILED',
             error_message = $3
         WHERE tenant_id = $1 AND id = $2`,
        [tenantId, documentId, errorMessage.slice(0, 2000)],
      );
    });
  }
}
