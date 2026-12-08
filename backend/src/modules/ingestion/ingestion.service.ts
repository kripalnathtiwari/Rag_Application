import { getEnv } from '../../config/env.js';
import { getLogger } from '../../config/logger.js';
import type { IngestionJobPayload, IngestionJobProgress } from '../../queues/ingestion.queue.js';
import type { OpenAIEmbeddingService } from '../embeddings/embeddings.service.js';
import type { StorageProvider } from '../storage/storage.types.js';
import type { ChunkerService } from './chunker.service.js';
import { formatPgVector, type IngestionRepository } from './ingestion.repository.js';
import type { TextExtractorService } from './textExtractor.service.js';

export type ProgressReporter = (progress: IngestionJobProgress) => Promise<void>;

export class DocumentIngestionService {
  constructor(
    private readonly repo: IngestionRepository,
    private readonly storage: StorageProvider,
    private readonly extractor: TextExtractorService,
    private readonly chunker: ChunkerService,
    private readonly embeddings: Pick<OpenAIEmbeddingService, 'embedTexts' | 'getModelInfo'>,
  ) {}

  async processDocumentJob(payload: IngestionJobPayload, reportProgress?: ProgressReporter): Promise<{ chunkCount: number }> {
    const env = getEnv();
    const logger = getLogger();

    const doc = await this.repo.markProcessing(payload.tenantId, payload.documentId);
    if (!doc) {
      throw new Error(`Document ${payload.documentId} not found for tenant ${payload.tenantId}`);
    }

    try {
      await reportProgress?.({ stage: 'downloading', percent: 10, message: 'Downloading document from storage' });
      const buffer = await this.storage.downloadObject(payload.storageKey);

      await reportProgress?.({ stage: 'extracting', percent: 30, message: 'Extracting and cleaning text' });
      const extracted = await this.extractor.extract({
        buffer,
        mimeType: payload.mimeType,
        filename: payload.originalFilename,
      });

      if (extracted.pages.length === 0) {
        throw new Error(`Document '${payload.originalFilename}' yielded no extractable text`);
      }

      await reportProgress?.({ stage: 'chunking', percent: 50, message: 'Chunking document content' });
      const chunks = this.chunker.chunkPages({
        pages: extracted.pages,
        documentId: payload.documentId,
        tenantId: payload.tenantId,
        courseId: payload.courseId,
        sourceFilename: payload.originalFilename,
        documentMetadata: doc.metadata ?? {},
        options: {
          chunkSizeTokens: env.CHUNK_SIZE_TOKENS,
          chunkOverlapTokens: env.CHUNK_OVERLAP_TOKENS,
        },
      });

      if (chunks.length === 0) {
        throw new Error(`Document '${payload.originalFilename}' produced zero chunks after cleaning`);
      }

      await reportProgress?.({
        stage: 'embedding',
        percent: 65,
        message: 'Generating embeddings',
        processedChunks: 0,
        totalChunks: chunks.length,
      });

      const { model, dimensions } = this.embeddings.getModelInfo();
      const cachedMap = await this.repo.getExistingChunkEmbeddings(payload.tenantId, payload.documentId);

      const uncachedIndices: number[] = [];
      const uncachedTexts: string[] = [];
      const resolvedVectors = new Array<string>(chunks.length);

      chunks.forEach((chunk, index) => {
        const cacheKey = `${model}:${chunk.contentSha256}`;
        const cached = cachedMap.get(cacheKey);
        if (cached) {
          resolvedVectors[index] = cached;
        } else {
          uncachedIndices.push(index);
          uncachedTexts.push(chunk.content);
        }
      });

      if (uncachedTexts.length > 0) {
        const embedResult = await this.embeddings.embedTexts(uncachedTexts);
        uncachedIndices.forEach((chunkIdx, i) => {
          resolvedVectors[chunkIdx] = formatPgVector(embedResult.embeddings[i]!);
        });
      }

      await reportProgress?.({
        stage: 'storing',
        percent: 85,
        message: 'Saving chunks and vectors to PostgreSQL',
        processedChunks: chunks.length,
        totalChunks: chunks.length,
      });

      const enrichedChunks = chunks.map((chunk, idx) => ({
        ...chunk,
        embeddingVectorSql: resolvedVectors[idx]!,
        embeddingModel: model,
      }));

      await this.repo.saveChunksAndComplete({
        tenantId: payload.tenantId,
        documentId: payload.documentId,
        chunks: enrichedChunks,
        embeddingModel: model,
        embeddingDimensions: dimensions,
        ftsLanguage: env.FTS_LANGUAGE,
      });

      await reportProgress?.({
        stage: 'completed',
        percent: 100,
        message: 'Ingestion completed',
        processedChunks: chunks.length,
        totalChunks: chunks.length,
      });

      logger.info(
        {
          tenantId: payload.tenantId,
          documentId: payload.documentId,
          chunkCount: chunks.length,
          reusedEmbeddings: chunks.length - uncachedTexts.length,
        },
        'Document ingestion completed',
      );

      return { chunkCount: chunks.length };
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Unknown ingestion failure';
      await this.repo.markFailed(payload.tenantId, payload.documentId, message).catch((dbErr) => {
        logger.error({ err: dbErr, documentId: payload.documentId }, 'Failed updating document status to FAILED');
      });
      await reportProgress?.({
        stage: 'failed',
        percent: 100,
        message,
      }).catch(() => undefined);
      throw err;
    }
  }
}
