import { Worker, type Job } from 'bullmq';
import type { Redis } from 'ioredis';
import { getEnv } from '../config/env.js';
import { getLogger } from '../config/logger.js';
import { ingestionJobsFailedTotal, workerProcessingDurationSeconds } from '../config/metrics.js';
import { OpenAIEmbeddingService } from '../modules/embeddings/embeddings.service.js';
import { ChunkerService } from '../modules/ingestion/chunker.service.js';
import { PostgresIngestionRepository } from '../modules/ingestion/ingestion.repository.js';
import { DocumentIngestionService } from '../modules/ingestion/ingestion.service.js';
import { TextExtractorService } from '../modules/ingestion/textExtractor.service.js';
import { createStorageProviderFromEnv } from '../modules/storage/storage.service.js';
import {
  createRedisConnection,
  INGESTION_QUEUE_NAME,
  type IngestionJobPayload,
} from '../queues/ingestion.queue.js';

export interface CreateIngestionWorkerOptions {
  connection?: Redis;
  concurrency?: number;
  ingestionService?: DocumentIngestionService;
}

export function createIngestionWorker(options: CreateIngestionWorkerOptions = {}): {
  worker: Worker<IngestionJobPayload>;
  connection: Redis;
} {
  const env = getEnv();
  const logger = getLogger();
  const connection = options.connection ?? createRedisConnection();

  const ingestionService =
    options.ingestionService ??
    new DocumentIngestionService(
      new PostgresIngestionRepository(),
      createStorageProviderFromEnv(),
      new TextExtractorService(),
      new ChunkerService(),
      new OpenAIEmbeddingService(),
    );

  const worker = new Worker<IngestionJobPayload>(
    INGESTION_QUEUE_NAME,
    async (job: Job<IngestionJobPayload>) => {
      const start = process.hrtime.bigint();
      try {
        const result = await ingestionService.processDocumentJob(job.data, async (progress) => {
          await job.updateProgress(progress);
        });
        const durationSec = Number(process.hrtime.bigint() - start) / 1e9;
        workerProcessingDurationSeconds.observe({ status: 'completed' }, durationSec);
        return result;
      } catch (err) {
        const durationSec = Number(process.hrtime.bigint() - start) / 1e9;
        workerProcessingDurationSeconds.observe({ status: 'failed' }, durationSec);
        const reason = err instanceof Error ? err.name : 'UnknownError';
        ingestionJobsFailedTotal.inc({ reason });
        throw err;
      }
    },
    {
      connection,
      concurrency: options.concurrency ?? env.WORKER_CONCURRENCY,
      limiter: {
        max: env.WORKER_CONCURRENCY * 2,
        duration: 1000,
      },
    },
  );

  worker.on('completed', (job) => {
    logger.info(
      {
        jobId: job.id,
        documentId: job.data.documentId,
        tenantId: job.data.tenantId,
      },
      'Ingestion job completed',
    );
  });

  worker.on('failed', (job, err) => {
    logger.error(
      {
        jobId: job?.id,
        documentId: job?.data.documentId,
        tenantId: job?.data.tenantId,
        attemptsMade: job?.attemptsMade,
        err: err.message,
      },
      'Ingestion job failed',
    );
  });

  worker.on('error', (err) => {
    logger.error({ err: err.message }, 'BullMQ worker error');
  });

  return { worker, connection };
}
