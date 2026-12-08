import { createHash } from 'node:crypto';
import { describe, expect, it, beforeEach, vi } from 'vitest';
import { resetEnvCache } from '../../src/config/env.js';
import { DocumentIngestionService } from '../../src/modules/ingestion/ingestion.service.js';
import { ChunkerService } from '../../src/modules/ingestion/chunker.service.js';
import { TextExtractorService } from '../../src/modules/ingestion/textExtractor.service.js';
import type { IngestionRepository } from '../../src/modules/ingestion/ingestion.repository.js';
import type { StorageProvider } from '../../src/modules/storage/storage.types.js';
import type { DocumentRecord } from '../../src/modules/documents/documents.types.js';

describe('Phase 7: DocumentIngestionService Orchestration', () => {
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
      CHUNK_SIZE_TOKENS: '200',
      CHUNK_OVERLAP_TOKENS: '40',
    });
    resetEnvCache();
  });

  const baseDoc: DocumentRecord = {
    id: 'doc-1',
    tenant_id: 'tenant-1',
    course_id: 'cs-101',
    uploaded_by: 'user-1',
    title: 'Notes',
    original_filename: 'notes.md',
    mime_type: 'text/markdown',
    byte_size: 100,
    sha256: 'abc',
    storage_key: 'tenants/tenant-1/documents/doc-1/notes.md',
    status: 'QUEUED',
    error_message: null,
    chunk_count: 0,
    embedding_model: null,
    embedding_dimensions: null,
    metadata: { topic: 'algorithms' },
    processed_at: null,
    created_at: new Date(),
    updated_at: new Date(),
  };

  it('reuses cached embeddings for unchanged chunks and reports progress stages', async () => {
    const content = '# Binary Search\n\nBinary search runs in O(log n) time.';
    const contentHash = createHash('sha256').update(content).digest('hex');

    const repo: IngestionRepository = {
      markProcessing: vi.fn().mockResolvedValue(baseDoc),
      getExistingChunkEmbeddings: vi
        .fn()
        .mockResolvedValue(new Map([[`text-embedding-3-small:${contentHash}`, '[0.5,0.5]']])),
      saveChunksAndComplete: vi.fn().mockResolvedValue(undefined),
      markFailed: vi.fn().mockResolvedValue(undefined),
    };

    const storage: StorageProvider = {
      uploadObject: vi.fn(),
      downloadObject: vi.fn().mockResolvedValue(Buffer.from(content)),
      deleteObject: vi.fn(),
      headObject: vi.fn(),
      getPresignedDownloadUrl: vi.fn(),
    };

    const embedTexts = vi.fn();
    const service = new DocumentIngestionService(
      repo,
      storage,
      new TextExtractorService(),
      new ChunkerService(),
      {
        embedTexts,
        getModelInfo: () => ({ model: 'text-embedding-3-small', dimensions: 1536 }),
      },
    );

    const stages: string[] = [];
    const res = await service.processDocumentJob(
      {
        documentId: 'doc-1',
        tenantId: 'tenant-1',
        courseId: 'cs-101',
        storageKey: baseDoc.storage_key,
        mimeType: 'text/markdown',
        originalFilename: 'notes.md',
      },
      async (p) => {
        stages.push(p.stage);
      },
    );

    expect(res.chunkCount).toBe(1);
    expect(embedTexts).not.toHaveBeenCalled(); // Cached!
    expect(repo.saveChunksAndComplete).toHaveBeenCalledTimes(1);
    expect(stages).toEqual(['downloading', 'extracting', 'chunking', 'embedding', 'storing', 'completed']);
  });

  it('marks document FAILED and emits failed progress when extraction fails', async () => {
    const repo: IngestionRepository = {
      markProcessing: vi.fn().mockResolvedValue(baseDoc),
      getExistingChunkEmbeddings: vi.fn(),
      saveChunksAndComplete: vi.fn(),
      markFailed: vi.fn().mockResolvedValue(undefined),
    };

    const storage: StorageProvider = {
      uploadObject: vi.fn(),
      downloadObject: vi.fn().mockResolvedValue(Buffer.from('   \n  ')),
      deleteObject: vi.fn(),
      headObject: vi.fn(),
      getPresignedDownloadUrl: vi.fn(),
    };

    const service = new DocumentIngestionService(
      repo,
      storage,
      new TextExtractorService(),
      new ChunkerService(),
      {
        embedTexts: vi.fn(),
        getModelInfo: () => ({ model: 'text-embedding-3-small', dimensions: 1536 }),
      },
    );

    await expect(
      service.processDocumentJob({
        documentId: 'doc-1',
        tenantId: 'tenant-1',
        courseId: 'cs-101',
        storageKey: baseDoc.storage_key,
        mimeType: 'text/markdown',
        originalFilename: 'notes.md',
      }),
    ).rejects.toThrow(/no extractable text/);

    expect(repo.markFailed).toHaveBeenCalledWith('tenant-1', 'doc-1', expect.stringContaining('no extractable text'));
  });
});
