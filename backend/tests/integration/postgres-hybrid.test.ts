import 'dotenv/config';
import { createHash, randomUUID } from 'node:crypto';
import { describe, expect, it, beforeAll, afterAll } from 'vitest';
import { Queue } from 'bullmq';
import { resetEnvCache } from '../../src/config/env.js';
import { closePool, getPool, withAuthLookupContext, withTenantContext } from '../../src/database/pool.js';
import { runMigrations } from '../../src/database/migrate.js';
import { PostgresAuthRepository } from '../../src/modules/auth/auth.repository.js';
import { AuthService } from '../../src/modules/auth/auth.service.js';
import { PostgresDocumentsRepository } from '../../src/modules/documents/documents.repository.js';
import { PostgresIngestionRepository, formatPgVector } from '../../src/modules/ingestion/ingestion.repository.js';
import { DocumentIngestionService } from '../../src/modules/ingestion/ingestion.service.js';
import { TextExtractorService } from '../../src/modules/ingestion/textExtractor.service.js';
import { ChunkerService } from '../../src/modules/ingestion/chunker.service.js';
import { PostgresRetrievalRepository } from '../../src/modules/retrieval/retrieval.repository.js';
import { HybridRetrievalService } from '../../src/modules/retrieval/retrieval.service.js';
import { NoopRerankerProvider } from '../../src/modules/reranking/reranking.service.js';
import { PostgresConversationsRepository } from '../../src/modules/conversations/conversations.repository.js';
import { ConversationsService } from '../../src/modules/conversations/conversations.service.js';
import { RagService } from '../../src/modules/rag/rag.service.js';
import { createIngestionWorker } from '../../src/workers/ingestion.worker.js';
import { PostgresStorageService } from '../../src/modules/storage/postgresStorage.service.js';
import {
  createRedisConnection,
  INGESTION_QUEUE_NAME,
  type IngestionJobPayload,
} from '../../src/queues/ingestion.queue.js';
import type { StorageProvider } from '../../src/modules/storage/storage.types.js';

const TEST_DB_URL = process.env.TEST_DATABASE_URL || process.env.DATABASE_URL || '';
const TEST_DB_SSL =
  process.env.TEST_DB_SSL ||
  process.env.DB_SSL ||
  (/sslmode=(require|verify-ca|verify-full)/i.test(TEST_DB_URL) ? 'true' : 'false');
const TEST_REDIS_URL = process.env.TEST_REDIS_URL || process.env.REDIS_URL || '';

function isConfiguredUrl(value: string): boolean {
  return (
    Boolean(value) &&
    !value.includes('<password>') &&
    !value.includes('<project-ref>') &&
    !value.includes('<endpoint>') &&
    !value.includes('replace-with-')
  );
}

function unitVector(seed: number, dims = 1536): number[] {
  const vec = new Array<number>(dims).fill(0);
  vec[seed % dims] = 0.9;
  vec[(seed + 1) % dims] = 0.4;
  return vec;
}

describe('PostgreSQL (Supabase), pgvector, FTS, RLS & BullMQ (Upstash) Integration Tests', () => {
  let dbError: string | null = null;
  let redisError: string | null = null;
  const createdTenantIds: string[] = [];

  beforeAll(async () => {
    Object.assign(process.env, {
      NODE_ENV: 'test',
      LOG_LEVEL: 'silent',
      DATABASE_URL: TEST_DB_URL || 'postgresql://unconfigured/missing',
      DB_SSL: TEST_DB_SSL,
      REDIS_URL: TEST_REDIS_URL || 'redis://unconfigured/missing',
      OPENAI_API_KEY: process.env.OPENAI_API_KEY || 'sk-integration-test-key',
      JWT_SECRET: process.env.JWT_SECRET || 'integration-test-jwt-secret-at-least-32-chars',
      R2_ACCOUNT_ID: process.env.R2_ACCOUNT_ID || 'acct',
      R2_ACCESS_KEY_ID: process.env.R2_ACCESS_KEY_ID || 'key',
      R2_SECRET_ACCESS_KEY: process.env.R2_SECRET_ACCESS_KEY || 'secret',
      R2_BUCKET: process.env.R2_BUCKET || 'bucket',
      R2_ENDPOINT: process.env.R2_ENDPOINT || 'https://acct.r2.cloudflarestorage.com',
      CHUNK_SIZE_TOKENS: '200',
      CHUNK_OVERLAP_TOKENS: '40',
    });
    resetEnvCache();

    if (!isConfiguredUrl(TEST_DB_URL)) {
      dbError = 'TEST_DATABASE_URL or DATABASE_URL is not configured with a live PostgreSQL/Supabase connection string.';
    } else {
      try {
        await getPool().query('SELECT 1');
        await runMigrations();
        const extRes = await getPool().query<{ exists: boolean }>(
          "SELECT EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'vector') AS exists",
        );
        if (!extRes.rows[0]?.exists) {
          dbError = 'pgvector extension is not enabled on the configured PostgreSQL database.';
        }
      } catch (err) {
        dbError = `PostgreSQL connection/migration failed: ${err instanceof Error ? err.message : String(err)}`;
      }
    }

    if (!isConfiguredUrl(TEST_REDIS_URL)) {
      redisError = 'TEST_REDIS_URL or REDIS_URL is not configured with a live Redis/Upstash TCP connection string.';
    } else {
      const redis = createRedisConnection(TEST_REDIS_URL);
      try {
        await redis.connect();
        const pong = await redis.ping();
        if (pong !== 'PONG') {
          redisError = `Unexpected Redis PING response: ${pong}`;
        }
      } catch (err) {
        redisError = `Redis TCP connection failed: ${err instanceof Error ? err.message : String(err)}`;
      } finally {
        await redis.quit().catch(() => undefined);
      }
    }
  });

  afterAll(async () => {
    if (!dbError && createdTenantIds.length > 0) {
      await withAuthLookupContext(async (client) => {
        await client.query('DELETE FROM tenants WHERE id = ANY($1::uuid[])', [createdTenantIds]);
      }).catch(() => undefined);
    }
    await closePool();
  });

  it(
    'enforces RLS tenant isolation and executes vector, keyword, RRF hybrid search, citations & cascade delete',
    async () => {
    if (dbError) {
      throw new Error(dbError);
    }

    const authRepo = new PostgresAuthRepository();
    const authService = new AuthService(authRepo);
    const docsRepo = new PostgresDocumentsRepository();
    const ingestionRepo = new PostgresIngestionRepository();
    const retrievalRepo = new PostgresRetrievalRepository();
    const convRepo = new PostgresConversationsRepository();
    const convService = new ConversationsService(convRepo);

    const suffix = randomUUID().slice(0, 8);
    const regA = await authService.register({
      email: `admin-a-${suffix}@example.com`,
      password: 'Password123!',
      tenantName: `Tenant A ${suffix}`,
    });
    const regB = await authService.register({
      email: `admin-b-${suffix}@example.com`,
      password: 'Password123!',
      tenantName: `Tenant B ${suffix}`,
    });
    createdTenantIds.push(regA.user.tenantId, regB.user.tenantId);

    const userA = {
      userId: regA.user.id,
      tenantId: regA.user.tenantId,
      email: regA.user.email,
      role: 'admin' as const,
    };
    const userB = {
      userId: regB.user.id,
      tenantId: regB.user.tenantId,
      email: regB.user.email,
      role: 'admin' as const,
    };

    const docAId = randomUUID();
    const docBId = randomUUID();
    const contentA1 = 'Binary search works on sorted arrays in O(log n) logarithmic time by halving the search interval.';
    const contentA2 = 'PostgreSQL Full-Text Search uses tsvector, websearch_to_tsquery, GIN indexes, and ts_rank_cd.';
    const contentB1 = 'Tenant B confidential financial roadmap and merger details.';

    await docsRepo.createDocument({
      id: docAId,
      tenantId: userA.tenantId,
      courseId: 'cs-101',
      uploadedBy: userA.userId,
      title: 'DSA & Search Notes',
      originalFilename: 'DSA Notes.pdf',
      mimeType: 'application/pdf',
      byteSize: 1024,
      sha256: createHash('sha256').update(docAId).digest('hex'),
      storageKey: `tenants/${userA.tenantId}/documents/${docAId}/DSA_Notes.pdf`,
      metadata: {},
    });

    await docsRepo.createDocument({
      id: docBId,
      tenantId: userB.tenantId,
      courseId: 'fin-101',
      uploadedBy: userB.userId,
      title: 'Tenant B Secrets',
      originalFilename: 'secrets.txt',
      mimeType: 'text/plain',
      byteSize: 512,
      sha256: createHash('sha256').update(docBId).digest('hex'),
      storageKey: `tenants/${userB.tenantId}/documents/${docBId}/secrets.txt`,
      metadata: {},
    });

    await ingestionRepo.saveChunksAndComplete({
      tenantId: userA.tenantId,
      documentId: docAId,
      chunks: [
        {
          documentId: docAId,
          tenantId: userA.tenantId,
          courseId: 'cs-101',
          chunkIndex: 0,
          content: contentA1,
          contentSha256: createHash('sha256').update(contentA1).digest('hex'),
          tokenCount: 20,
          pageNumber: 24,
          sourceFilename: 'DSA Notes.pdf',
          metadata: {},
          embeddingVectorSql: formatPgVector(unitVector(10)),
          embeddingModel: 'text-embedding-3-small',
        },
        {
          documentId: docAId,
          tenantId: userA.tenantId,
          courseId: 'cs-101',
          chunkIndex: 1,
          content: contentA2,
          contentSha256: createHash('sha256').update(contentA2).digest('hex'),
          tokenCount: 20,
          pageNumber: 25,
          sourceFilename: 'DSA Notes.pdf',
          metadata: {},
          embeddingVectorSql: formatPgVector(unitVector(200)),
          embeddingModel: 'text-embedding-3-small',
        },
      ],
      embeddingModel: 'text-embedding-3-small',
      embeddingDimensions: 1536,
      ftsLanguage: 'english',
    });

    await ingestionRepo.saveChunksAndComplete({
      tenantId: userB.tenantId,
      documentId: docBId,
      chunks: [
        {
          documentId: docBId,
          tenantId: userB.tenantId,
          courseId: 'fin-101',
          chunkIndex: 0,
          content: contentB1,
          contentSha256: createHash('sha256').update(contentB1).digest('hex'),
          tokenCount: 15,
          pageNumber: 1,
          sourceFilename: 'secrets.txt',
          metadata: {},
          embeddingVectorSql: formatPgVector(unitVector(10)),
          embeddingModel: 'text-embedding-3-small',
        },
      ],
      embeddingModel: 'text-embedding-3-small',
      embeddingDimensions: 1536,
      ftsLanguage: 'english',
    });

    // Direct PostgreSQL RLS check: querying documents without tenant filter must ONLY return Tenant A rows
    const rlsRows = await withTenantContext({ tenantId: userA.tenantId }, async (client) => {
      const res = await client.query<{ id: string }>('SELECT id FROM documents');
      return res.rows.map((r) => r.id);
    });
    expect(rlsRows).toContain(docAId);
    expect(rlsRows).not.toContain(docBId);

    // Semantic search for Tenant A
    const semanticHits = await retrievalRepo.semanticSearch({
      filters: { tenantId: userA.tenantId, allowedCourseIds: null },
      queryEmbedding: unitVector(10),
      limit: 5,
    });
    expect(semanticHits.length).toBeGreaterThanOrEqual(1);
    expect(semanticHits[0]!.documentId).toBe(docAId);
    expect(semanticHits.every((c) => c.documentId === docAId)).toBe(true);

    // Keyword search for exact technical term
    const keywordHits = await retrievalRepo.keywordSearch({
      filters: { tenantId: userA.tenantId, allowedCourseIds: null },
      query: 'websearch_to_tsquery GIN',
      language: 'english',
      limit: 5,
    });
    expect(keywordHits).toHaveLength(1);
    expect(keywordHits[0]!.pageNumber).toBe(25);

    // Hybrid search + RAG answer + citation persistence
    const retrievalService = new HybridRetrievalService(
      retrievalRepo,
      { embedQuery: async () => unitVector(10) },
      new NoopRerankerProvider(),
      authRepo,
    );

    const ragService = new RagService(retrievalService, convService, {
      openai: {
        responses: {
          create: async () => ({
            output_text: 'Binary search divides the search interval in half [S1].',
            usage: { input_tokens: 80, output_tokens: 14, total_tokens: 94 },
          }),
        } as unknown as never,
      },
    });

    const chatRes = await ragService.chat(userA, {
      question: 'How does binary search work?',
      stream: false,
    });
    expect(chatRes.citations[0]!.documentId).toBe(docAId);
    expect(chatRes.citations[0]!.page).toBe(24);

    // Tenant B cannot see Tenant A's conversation
    await expect(convService.getConversationWithMessages(userB, chatRes.conversationId)).rejects.toThrow(
      /Conversation not found/,
    );

    // Document deletion cascades chunks
    const deleted = await docsRepo.deleteDocument(userA.tenantId, docAId);
    expect(deleted?.id).toBe(docAId);
    const remainingChunks = await withTenantContext({ tenantId: userA.tenantId }, async (client) => {
      const res = await client.query<{ count: string }>(
        'SELECT COUNT(*)::text AS count FROM document_chunks WHERE document_id = $1',
        [docAId],
      );
      return Number(res.rows[0]?.count ?? 0);
    });
    expect(remainingChunks).toBe(0);

    // Supabase document_blobs binary storage + RLS + cascade delete on document removal
    const pgStorage = new PostgresStorageService();
    const blobDocId = randomUUID();
    const blobKey = `tenants/${userA.tenantId}/documents/${blobDocId}/sample.pdf`;
    const pdfPayload = Buffer.from('%PDF-1.7\n%Sample stored in Supabase document_blobs', 'latin1');

    await docsRepo.createDocument({
      id: blobDocId,
      tenantId: userA.tenantId,
      courseId: null,
      uploadedBy: userA.userId,
      title: 'Blob PDF',
      originalFilename: 'sample.pdf',
      mimeType: 'application/pdf',
      byteSize: pdfPayload.length,
      sha256: createHash('sha256').update(pdfPayload).digest('hex'),
      storageKey: blobKey,
      metadata: {},
    });

    await pgStorage.uploadObject({
      key: blobKey,
      body: pdfPayload,
      contentType: 'application/pdf',
      metadata: { tenantId: userA.tenantId, documentId: blobDocId },
    });

    const head = await pgStorage.headObject(blobKey);
    expect(head?.contentLength).toBe(pdfPayload.length);
    const downloaded = await pgStorage.downloadObject(blobKey);
    expect(downloaded.equals(pdfPayload)).toBe(true);

    // Deleting document removes blob automatically via trigger
    await docsRepo.deleteDocument(userA.tenantId, blobDocId);
    expect(await pgStorage.headObject(blobKey)).toBeNull();
  },
  60_000,
  );

  it(
    'processes and retries ingestion jobs end-to-end via BullMQ & Redis TCP worker',
    async () => {
    if (dbError) {
      throw new Error(dbError);
    }
    if (redisError) {
      throw new Error(redisError);
    }

    const authService = new AuthService(new PostgresAuthRepository());
    const docsRepo = new PostgresDocumentsRepository();
    const ingestionRepo = new PostgresIngestionRepository();

    const suffix = randomUUID().slice(0, 8);
    const reg = await authService.register({
      email: `worker-${suffix}@example.com`,
      password: 'Password123!',
      tenantName: `Worker Org ${suffix}`,
    });
    createdTenantIds.push(reg.user.tenantId);

    const docId = randomUUID();
    const docText = '# Redis Worker Test\n\nBullMQ retries transient failures with exponential backoff.';
    const storageKey = `tenants/${reg.user.tenantId}/documents/${docId}/worker.md`;

    await docsRepo.createDocument({
      id: docId,
      tenantId: reg.user.tenantId,
      courseId: null,
      uploadedBy: reg.user.id,
      title: 'Worker Doc',
      originalFilename: 'worker.md',
      mimeType: 'text/markdown',
      byteSize: Buffer.byteLength(docText),
      sha256: createHash('sha256').update(docText).digest('hex'),
      storageKey,
      metadata: {},
    });

    let downloadCalls = 0;
    const mockStorage: StorageProvider = {
      uploadObject: async () => undefined,
      downloadObject: async () => {
        downloadCalls++;
        if (downloadCalls === 1) {
          throw new Error('Transient R2 timeout');
        }
        return Buffer.from(docText);
      },
      deleteObject: async () => undefined,
      headObject: async () => null,
      getPresignedDownloadUrl: async () => '',
    };

    const ingestionService = new DocumentIngestionService(
      ingestionRepo,
      mockStorage,
      new TextExtractorService(),
      new ChunkerService(),
      {
        embedTexts: async (texts) => ({
          embeddings: texts.map((_, i) => unitVector(i + 1)),
          model: 'text-embedding-3-small',
          dimensions: 1536,
          totalTokens: 15,
        }),
        getModelInfo: () => ({ model: 'text-embedding-3-small', dimensions: 1536 }),
      },
    );

    const workerConn = createRedisConnection(TEST_REDIS_URL);
    await workerConn.connect();
    const { worker } = createIngestionWorker({
      connection: workerConn,
      concurrency: 2,
      ingestionService,
    });

    const queueConn = createRedisConnection(TEST_REDIS_URL);
    await queueConn.connect();
    const queue = new Queue<IngestionJobPayload>(INGESTION_QUEUE_NAME, { connection: queueConn });

    let job;
    try {
      job = await queue.add(
        'ingest-document',
        {
          documentId: docId,
          tenantId: reg.user.tenantId,
          courseId: null,
          storageKey,
          mimeType: 'text/markdown',
          originalFilename: 'worker.md',
        },
        {
          jobId: `integration-${docId}`,
          attempts: 3,
          backoff: { type: 'fixed', delay: 200 },
        },
      );

      let finalDoc = await docsRepo.findById(reg.user.tenantId, docId);
      const deadline = Date.now() + 20_000;
      while (finalDoc?.status !== 'COMPLETED' && Date.now() < deadline) {
        await new Promise((r) => setTimeout(r, 250));
        finalDoc = await docsRepo.findById(reg.user.tenantId, docId);
      }

      expect(downloadCalls).toBe(2);
      expect(finalDoc?.status).toBe('COMPLETED');
      expect(finalDoc?.chunk_count).toBeGreaterThanOrEqual(1);
      const state = await job.getState();
      expect(state).toBe('completed');
    } finally {
      if (job) {
        await job.remove().catch(() => undefined);
      }
      await worker.close();
      await queue.close();
      await workerConn.quit();
      await queueConn.quit();
    }
  },
  60_000,
  );
});
