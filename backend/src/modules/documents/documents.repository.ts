import { timedQuery, withTenantContext } from '../../database/pool.js';
import type { DocumentRecord, DocumentStatus } from './documents.types.js';

export interface DocumentsRepository {
  findBySha256(tenantId: string, courseId: string | null, sha256: string): Promise<DocumentRecord | null>;
  createDocument(input: {
    id: string;
    tenantId: string;
    courseId: string | null;
    uploadedBy: string;
    title: string;
    originalFilename: string;
    mimeType: string;
    byteSize: number;
    sha256: string;
    storageKey: string;
    metadata: Record<string, unknown>;
  }): Promise<DocumentRecord>;
  findById(tenantId: string, documentId: string): Promise<DocumentRecord | null>;
  listDocuments(params: {
    tenantId: string;
    courseId?: string;
    allowedCourseIds: string[] | null;
    status?: DocumentStatus;
    limit: number;
    offset: number;
  }): Promise<{ documents: DocumentRecord[]; total: number }>;
  deleteDocument(tenantId: string, documentId: string): Promise<DocumentRecord | null>;
  markQueuedForReprocess(tenantId: string, documentId: string): Promise<DocumentRecord | null>;
}

export class PostgresDocumentsRepository implements DocumentsRepository {
  async findBySha256(tenantId: string, courseId: string | null, sha256: string): Promise<DocumentRecord | null> {
    return withTenantContext({ tenantId }, async (client) => {
      const res = await timedQuery<DocumentRecord>(
        client,
        'documents_find_by_sha256',
        `SELECT * FROM documents
         WHERE tenant_id = $1
           AND COALESCE(course_id, '') = COALESCE($2, '')
           AND sha256 = $3
         LIMIT 1`,
        [tenantId, courseId, sha256],
      );
      return res.rows[0] ?? null;
    });
  }

  async createDocument(input: {
    id: string;
    tenantId: string;
    courseId: string | null;
    uploadedBy: string;
    title: string;
    originalFilename: string;
    mimeType: string;
    byteSize: number;
    sha256: string;
    storageKey: string;
    metadata: Record<string, unknown>;
  }): Promise<DocumentRecord> {
    return withTenantContext({ tenantId: input.tenantId, userId: input.uploadedBy }, async (client) => {
      const res = await timedQuery<DocumentRecord>(
        client,
        'documents_create',
        `INSERT INTO documents (
           id, tenant_id, course_id, uploaded_by, title, original_filename,
           mime_type, byte_size, sha256, storage_key, status, metadata
         )
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, 'QUEUED', $11::jsonb)
         RETURNING *`,
        [
          input.id,
          input.tenantId,
          input.courseId,
          input.uploadedBy,
          input.title,
          input.originalFilename,
          input.mimeType,
          input.byteSize,
          input.sha256,
          input.storageKey,
          JSON.stringify(input.metadata),
        ],
      );
      return res.rows[0]!;
    });
  }

  async findById(tenantId: string, documentId: string): Promise<DocumentRecord | null> {
    return withTenantContext({ tenantId }, async (client) => {
      const res = await timedQuery<DocumentRecord>(
        client,
        'documents_find_by_id',
        `SELECT * FROM documents WHERE tenant_id = $1 AND id = $2`,
        [tenantId, documentId],
      );
      return res.rows[0] ?? null;
    });
  }

  async listDocuments(params: {
    tenantId: string;
    courseId?: string;
    allowedCourseIds: string[] | null;
    status?: DocumentStatus;
    limit: number;
    offset: number;
  }): Promise<{ documents: DocumentRecord[]; total: number }> {
    return withTenantContext({ tenantId: params.tenantId }, async (client) => {
      const conditions: string[] = ['tenant_id = $1'];
      const values: unknown[] = [params.tenantId];
      let idx = 2;

      if (params.courseId) {
        conditions.push(`course_id = $${idx++}`);
        values.push(params.courseId);
      }
      if (params.allowedCourseIds !== null) {
        conditions.push(`course_id = ANY($${idx++}::text[])`);
        values.push(params.allowedCourseIds);
      }
      if (params.status) {
        conditions.push(`status = $${idx++}`);
        values.push(params.status);
      }

      const whereSql = conditions.join(' AND ');

      const countRes = await timedQuery<{ total: string }>(
        client,
        'documents_count',
        `SELECT COUNT(*)::text AS total FROM documents WHERE ${whereSql}`,
        values,
      );

      const listRes = await timedQuery<DocumentRecord>(
        client,
        'documents_list',
        `SELECT * FROM documents
         WHERE ${whereSql}
         ORDER BY created_at DESC
         LIMIT $${idx++} OFFSET $${idx++}`,
        [...values, params.limit, params.offset],
      );

      return {
        documents: listRes.rows,
        total: Number(countRes.rows[0]?.total ?? 0),
      };
    });
  }

  async deleteDocument(tenantId: string, documentId: string): Promise<DocumentRecord | null> {
    return withTenantContext({ tenantId }, async (client) => {
      // document_chunks cascade via FK ON DELETE CASCADE
      const res = await timedQuery<DocumentRecord>(
        client,
        'documents_delete',
        `DELETE FROM documents WHERE tenant_id = $1 AND id = $2 RETURNING *`,
        [tenantId, documentId],
      );
      return res.rows[0] ?? null;
    });
  }

  async markQueuedForReprocess(tenantId: string, documentId: string): Promise<DocumentRecord | null> {
    return withTenantContext({ tenantId }, async (client) => {
      const res = await timedQuery<DocumentRecord>(
        client,
        'documents_reprocess',
        `UPDATE documents
         SET status = 'QUEUED',
             error_message = NULL,
             processed_at = NULL
         WHERE tenant_id = $1 AND id = $2
         RETURNING *`,
        [tenantId, documentId],
      );
      return res.rows[0] ?? null;
    });
  }
}
