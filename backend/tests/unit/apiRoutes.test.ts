import { describe, expect, it, beforeEach, vi } from 'vitest';
import request from 'supertest';
import jwt from 'jsonwebtoken';
import { resetEnvCache } from '../../src/config/env.js';
import { createApp } from '../../src/app.js';
import { AuthService } from '../../src/modules/auth/auth.service.js';
import { DocumentsService } from '../../src/modules/documents/documents.service.js';
import { HybridRetrievalService } from '../../src/modules/retrieval/retrieval.service.js';
import { NoopRerankerProvider } from '../../src/modules/reranking/reranking.service.js';
import { ConversationsService } from '../../src/modules/conversations/conversations.service.js';
import { RagService } from '../../src/modules/rag/rag.service.js';
import type { AuthRepository } from '../../src/modules/auth/auth.repository.js';
import type { DocumentsRepository } from '../../src/modules/documents/documents.repository.js';
import type { DocumentRecord } from '../../src/modules/documents/documents.types.js';
import type { ConversationsRepository } from '../../src/modules/conversations/conversations.repository.js';
import type { ConversationRecord, MessageRecord } from '../../src/modules/conversations/conversations.types.js';
import type { StorageProvider } from '../../src/modules/storage/storage.types.js';
import type { IngestionQueueClient } from '../../src/queues/ingestion.queue.js';
import type { RetrievedChunk } from '../../src/modules/retrieval/retrieval.types.js';

function setupEnv() {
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
  });
  resetEnvCache();
}

describe('End-to-End REST API Route Coverage', () => {
  const tenantId = '11111111-1111-4111-8111-111111111111';
  const userId = '22222222-2222-4222-8222-222222222222';
  const docId = '33333333-3333-4333-8333-333333333333';
  const convId = '44444444-4444-4444-8444-444444444444';
  const chunkId = '55555555-5555-4555-8555-555555555555';
  let accessToken: string;

  beforeEach(() => {
    setupEnv();
    accessToken = jwt.sign(
      { sub: userId, tenantId, email: 'user@acme.com', role: 'admin', type: 'access' },
      process.env.JWT_SECRET!,
      { expiresIn: '15m' },
    );
  });

  function createFullMockApp() {
    const authRepo: AuthRepository = {
      createTenantWithAdmin: vi.fn(),
      createUserInTenant: vi.fn(),
      findUsersByEmail: vi.fn(),
      findUserById: vi.fn(),
      getUserCourseIds: vi.fn().mockResolvedValue([]),
      storeRefreshToken: vi.fn(),
      findActiveRefreshToken: vi.fn(),
      revokeRefreshToken: vi.fn(),
    };

    const sampleDoc: DocumentRecord = {
      id: docId,
      tenant_id: tenantId,
      course_id: 'cs-101',
      uploaded_by: userId,
      title: 'DSA Notes',
      original_filename: 'DSA Notes.pdf',
      mime_type: 'application/pdf',
      byte_size: 2048,
      sha256: 'abc123',
      storage_key: `tenants/${tenantId}/documents/${docId}/DSA_Notes.pdf`,
      status: 'COMPLETED',
      error_message: null,
      chunk_count: 5,
      embedding_model: 'text-embedding-3-small',
      embedding_dimensions: 1536,
      metadata: {},
      processed_at: new Date(),
      created_at: new Date(),
      updated_at: new Date(),
    };

    const docsRepo: DocumentsRepository = {
      findBySha256: vi.fn().mockResolvedValue(null),
      createDocument: vi.fn().mockResolvedValue(sampleDoc),
      findById: vi.fn().mockResolvedValue(sampleDoc),
      listDocuments: vi.fn().mockResolvedValue({ documents: [sampleDoc], total: 1 }),
      deleteDocument: vi.fn().mockResolvedValue(sampleDoc),
      markQueuedForReprocess: vi.fn().mockResolvedValue({ ...sampleDoc, status: 'QUEUED' }),
    };

    const storage: StorageProvider = {
      uploadObject: vi.fn().mockResolvedValue(undefined),
      downloadObject: vi.fn(),
      deleteObject: vi.fn().mockResolvedValue(undefined),
      headObject: vi.fn(),
      getPresignedDownloadUrl: vi.fn(),
    };

    const queue: IngestionQueueClient = {
      enqueueDocumentIngestion: vi.fn().mockResolvedValue('job-42'),
      getJobStatus: vi.fn().mockResolvedValue({
        jobId: 'job-42',
        state: 'active',
        progress: { stage: 'embedding', percent: 65, processedChunks: 3, totalChunks: 5 },
        attemptsMade: 1,
        data: {
          documentId: docId,
          tenantId,
          courseId: 'cs-101',
          storageKey: sampleDoc.storage_key,
          mimeType: sampleDoc.mime_type,
          originalFilename: sampleDoc.original_filename,
        },
        timestamp: Date.now(),
      }),
      refreshQueueMetrics: vi.fn(),
      close: vi.fn(),
    };

    const sampleChunk: RetrievedChunk = {
      chunkId,
      documentId: docId,
      documentTitle: 'DSA Notes',
      originalFilename: 'DSA Notes.pdf',
      courseId: 'cs-101',
      chunkIndex: 0,
      pageNumber: 24,
      content: 'Binary search works by repeatedly dividing the search interval in half.',
      metadata: {},
      semanticScore: 0.91,
      semanticRank: 1,
      keywordScore: 0.72,
      keywordRank: 1,
      rrfScore: 2 / 61,
      finalScore: 2 / 61,
    };

    const retrievalRepo = {
      semanticSearch: vi.fn().mockResolvedValue([sampleChunk]),
      keywordSearch: vi.fn().mockResolvedValue([sampleChunk]),
    };

    const retrievalService = new HybridRetrievalService(
      retrievalRepo,
      { embedQuery: vi.fn().mockResolvedValue(new Array(1536).fill(0.1)) },
      new NoopRerankerProvider(),
      authRepo,
    );

    const conv: ConversationRecord = {
      id: convId,
      tenant_id: tenantId,
      user_id: userId,
      course_id: 'cs-101',
      title: 'Binary Search Chat',
      created_at: new Date(),
      updated_at: new Date(),
    };
    const messages: MessageRecord[] = [];

    const convRepo: ConversationsRepository = {
      createConversation: vi.fn().mockResolvedValue(conv),
      findById: vi.fn().mockResolvedValue(conv),
      listConversations: vi.fn().mockResolvedValue({ conversations: [conv], total: 1 }),
      renameConversation: vi.fn().mockImplementation(async (_t, _u, _id, title) => ({ ...conv, title })),
      deleteConversation: vi.fn().mockResolvedValue(true),
      addMessage: vi.fn().mockImplementation(async (input) => {
        const msg: MessageRecord = {
          id: `msg-${messages.length + 1}`,
          tenant_id: input.tenantId,
          conversation_id: input.conversationId,
          role: input.role,
          content: input.content,
          citations: input.citations ?? [],
          token_usage: input.tokenUsage ?? null,
          created_at: new Date(),
        };
        messages.push(msg);
        return msg;
      }),
      getMessages: vi.fn().mockImplementation(async () => messages),
    };

    const convService = new ConversationsService(convRepo);
    const ragService = new RagService(retrievalService, convService, {
      openai: {
        responses: {
          create: vi.fn().mockImplementation(async (params: { stream?: boolean }) => {
            if (params.stream) {
              return (async function* () {
                yield { type: 'response.output_text.delta', delta: 'Binary search ' };
                yield { type: 'response.output_text.delta', delta: 'halves the interval [S1].' };
                yield {
                  type: 'response.completed',
                  response: { usage: { input_tokens: 40, output_tokens: 10, total_tokens: 50 } },
                };
              })();
            }
            return {
              output_text: 'Binary search halves the interval [S1].',
              usage: { input_tokens: 40, output_tokens: 10, total_tokens: 50 },
            };
          }),
        } as unknown as never,
      },
    });

    const authService = new AuthService(authRepo);
    const docsService = new DocumentsService(docsRepo, storage, queue, authRepo);

    return createApp({
      authService,
      storageProvider: storage,
      ingestionQueue: queue,
      documentsService: docsService,
      retrievalService,
      conversationsService: convService,
      ragService,
      checkReadiness: async () => ({ ok: false, details: { database: 'error', redis: 'ok' } }),
    });
  }

  it('handles document list, get, reprocess, delete, and ingestion progress endpoints', async () => {
    const app = createFullMockApp();

    const listRes = await request(app).get('/api/v1/documents').set('Authorization', `Bearer ${accessToken}`);
    expect(listRes.status).toBe(200);
    expect(listRes.body.data).toHaveLength(1);

    const getRes = await request(app).get(`/api/v1/documents/${docId}`).set('Authorization', `Bearer ${accessToken}`);
    expect(getRes.status).toBe(200);
    expect(getRes.body.data.originalFilename).toBe('DSA Notes.pdf');

    const reprocessRes = await request(app)
      .post(`/api/v1/documents/${docId}/reprocess`)
      .set('Authorization', `Bearer ${accessToken}`);
    expect(reprocessRes.status).toBe(202);
    expect(reprocessRes.body.data.jobId).toBe('job-42');

    const progressRes = await request(app)
      .get('/api/v1/ingestion/job-42/progress')
      .set('Authorization', `Bearer ${accessToken}`);
    expect(progressRes.status).toBe(200);
    expect(progressRes.body.data.progress.percent).toBe(65);

    const delRes = await request(app)
      .delete(`/api/v1/documents/${docId}`)
      .set('Authorization', `Bearer ${accessToken}`);
    expect(delRes.status).toBe(200);
  });

  it('handles semantic, keyword, and hybrid search endpoints', async () => {
    const app = createFullMockApp();

    for (const path of ['/api/v1/search/semantic', '/api/v1/search/keyword', '/api/v1/search/hybrid']) {
      const res = await request(app)
        .post(path)
        .set('Authorization', `Bearer ${accessToken}`)
        .send({ query: 'binary search' });
      expect(res.status).toBe(200);
      expect(res.body.data.results).toHaveLength(1);
    }
  });

  it('handles rag/chat (sync + SSE streaming), conversation CRUD, and /ready 503', async () => {
    const app = createFullMockApp();

    const chatRes = await request(app)
      .post('/api/v1/rag/chat')
      .set('Authorization', `Bearer ${accessToken}`)
      .send({ question: 'Explain binary search', stream: false });
    expect(chatRes.status).toBe(200);
    expect(chatRes.body.data.citations[0].page).toBe(24);

    const streamRes = await request(app)
      .post('/api/v1/rag/chat')
      .set('Authorization', `Bearer ${accessToken}`)
      .send({ question: 'Explain binary search', conversationId: convId, stream: true });
    expect(streamRes.status).toBe(200);
    expect(streamRes.headers['content-type']).toContain('text/event-stream');
    expect(streamRes.text).toContain('event: metadata');
    expect(streamRes.text).toContain('event: delta');
    expect(streamRes.text).toContain('event: done');

    const listConv = await request(app)
      .get('/api/v1/rag/conversations')
      .set('Authorization', `Bearer ${accessToken}`);
    expect(listConv.status).toBe(200);
    expect(listConv.body.data).toHaveLength(1);

    const renameConv = await request(app)
      .patch(`/api/v1/rag/conversations/${convId}`)
      .set('Authorization', `Bearer ${accessToken}`)
      .send({ title: 'Updated Title' });
    expect(renameConv.status).toBe(200);
    expect(renameConv.body.data.title).toBe('Updated Title');

    const getConv = await request(app)
      .get(`/api/v1/rag/conversations/${convId}`)
      .set('Authorization', `Bearer ${accessToken}`);
    expect(getConv.status).toBe(200);
    expect(getConv.body.data.messages.length).toBeGreaterThanOrEqual(2);

    const delConv = await request(app)
      .delete(`/api/v1/rag/conversations/${convId}`)
      .set('Authorization', `Bearer ${accessToken}`);
    expect(delConv.status).toBe(200);

    const readyRes = await request(app).get('/ready');
    expect(readyRes.status).toBe(503);
  });
});
