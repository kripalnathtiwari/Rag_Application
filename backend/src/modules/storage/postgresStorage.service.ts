import { timedQuery, withTenantContext } from '../../database/pool.js';
import type { StorageObjectMetadata, StorageProvider, UploadObjectInput } from './storage.types.js';

interface DocumentBlobRow {
  storage_key: string;
  content_type: string;
  byte_size: number;
  data: Buffer;
}

interface DocumentBlobHeadRow {
  storage_key: string;
  content_type: string;
  byte_size: number;
}

export function parseTenantAndDocumentFromStorageKey(
  key: string,
  metadata?: Record<string, string>,
): { tenantId: string; documentId: string } {
  const match = /^tenants\/([0-9a-fA-F-]{36})\/documents\/([0-9a-fA-F-]{36})\//.exec(key);
  const tenantId = metadata?.tenantId ?? match?.[1];
  const documentId = metadata?.documentId ?? match?.[2];
  if (!tenantId || !documentId) {
    throw new Error(`Cannot determine tenantId and documentId from storage key: ${key}`);
  }
  return { tenantId, documentId };
}

/**
 * Stores uploaded PDF/DOCX/TXT/Markdown/CSV binary payloads directly in PostgreSQL (Supabase).
 */
export class PostgresStorageService implements StorageProvider {
  async uploadObject(input: UploadObjectInput): Promise<void> {
    const { tenantId, documentId } = parseTenantAndDocumentFromStorageKey(input.key, input.metadata);

    await withTenantContext({ tenantId }, async (client) => {
      await timedQuery(
        client,
        'storage_pg_upload',
        `INSERT INTO document_blobs (
           storage_key, tenant_id, document_id, content_type, byte_size, data, metadata
         )
         VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb)
         ON CONFLICT (storage_key) DO UPDATE SET
           content_type = EXCLUDED.content_type,
           byte_size = EXCLUDED.byte_size,
           data = EXCLUDED.data,
           metadata = EXCLUDED.metadata`,
        [
          input.key,
          tenantId,
          documentId,
          input.contentType,
          input.body.length,
          input.body,
          JSON.stringify(input.metadata ?? {}),
        ],
      );
    });
  }

  async downloadObject(key: string): Promise<Buffer> {
    const { tenantId } = parseTenantAndDocumentFromStorageKey(key);

    return withTenantContext({ tenantId }, async (client) => {
      const res = await timedQuery<DocumentBlobRow>(
        client,
        'storage_pg_download',
        `SELECT storage_key, content_type, byte_size, data
         FROM document_blobs
         WHERE tenant_id = $1 AND storage_key = $2`,
        [tenantId, key],
      );
      const row = res.rows[0];
      if (!row) {
        throw new Error(`Storage object not found in database for key: ${key}`);
      }
      return Buffer.isBuffer(row.data) ? row.data : Buffer.from(row.data);
    });
  }

  async deleteObject(key: string): Promise<void> {
    const { tenantId } = parseTenantAndDocumentFromStorageKey(key);

    await withTenantContext({ tenantId }, async (client) => {
      await timedQuery(
        client,
        'storage_pg_delete',
        `DELETE FROM document_blobs WHERE tenant_id = $1 AND storage_key = $2`,
        [tenantId, key],
      );
    });
  }

  async headObject(key: string): Promise<StorageObjectMetadata | null> {
    const { tenantId } = parseTenantAndDocumentFromStorageKey(key);

    return withTenantContext({ tenantId }, async (client) => {
      const res = await timedQuery<DocumentBlobHeadRow>(
        client,
        'storage_pg_head',
        `SELECT storage_key, content_type, byte_size
         FROM document_blobs
         WHERE tenant_id = $1 AND storage_key = $2`,
        [tenantId, key],
      );
      const row = res.rows[0];
      if (!row) return null;
      return {
        key: row.storage_key,
        contentLength: Number(row.byte_size),
        contentType: row.content_type,
      };
    });
  }

  async getPresignedDownloadUrl(key: string): Promise<string> {
    return `supabase-db://${key}`;
  }
}
