import { Queue, type JobsOptions } from 'bullmq';
import { Redis } from 'ioredis';
import { getEnv } from '../config/env.js';
import { getLogger } from '../config/logger.js';
import { ingestionQueueDepth } from '../config/metrics.js';

export const INGESTION_QUEUE_NAME = 'document-ingestion';

export interface IngestionJobPayload {
  documentId: string;
  tenantId: string;
  courseId: string | null;
  storageKey: string;
  mimeType: string;
  originalFilename: string;
  reprocess?: boolean;
}

export interface IngestionJobProgress {
  stage: 'downloading' | 'extracting' | 'chunking' | 'embedding' | 'storing' | 'completed' | 'failed';
  percent: number;
  message?: string;
  processedChunks?: number;
  totalChunks?: number;
}

export interface IngestionJobStatus {
  jobId: string;
  state: string;
  progress: IngestionJobProgress | number;
  attemptsMade: number;
  failedReason?: string;
  data: IngestionJobPayload;
  timestamp: number;
  finishedOn?: number;
  processedOn?: number;
}

export interface IngestionQueueClient {
  enqueueDocumentIngestion(payload: IngestionJobPayload): Promise<string>;
  getJobStatus(jobId: string): Promise<IngestionJobStatus | null>;
  refreshQueueMetrics(): Promise<void>;
  close(): Promise<void>;
}

export function createRedisConnection(redisUrl?: string): Redis {
  const url = redisUrl ?? getEnv().REDIS_URL;
  const logger = getLogger();
  const isTls = url.startsWith('rediss://');

  const client = new Redis(url, {
    maxRetriesPerRequest: null,
    enableReadyCheck: false,
    lazyConnect: true,
    connectTimeout: 15_000,
    keepAlive: 30_000,
    retryStrategy: (times: number) => Math.min(times * 250, 5000),
    reconnectOnError: (err: Error) => /READONLY|ECONNRESET|ETIMEDOUT|Connection is closed/i.test(err.message),
    tls: isTls ? {} : undefined,
  });

  client.on('reconnecting', (delayMs: number) => {
    logger.warn({ delayMs, tls: isTls }, 'Redis TCP connection reconnecting');
  });

  client.on('error', (err: Error) => {
    // Log sanitized error message only (never log REDIS_URL credentials); prevents unhandled EventEmitter crashes
    logger.error({ err: err.message }, 'Redis TCP connection error');
  });

  return client;
}

export class BullMqIngestionQueue implements IngestionQueueClient {
  private readonly connection: Redis;
  private readonly queue: Queue<IngestionJobPayload>;

  constructor(redisUrl?: string) {
    this.connection = createRedisConnection(redisUrl);
    this.queue = new Queue<IngestionJobPayload>(INGESTION_QUEUE_NAME, {
      connection: this.connection,
      defaultJobOptions: {
        attempts: 4,
        backoff: {
          type: 'exponential',
          delay: 2000,
        },
        removeOnComplete: {
          age: 24 * 3600,
          count: 1000,
        },
        removeOnFail: {
          age: 7 * 24 * 3600,
          count: 1000,
        },
      } satisfies JobsOptions,
    });
  }

  getRawQueue(): Queue<IngestionJobPayload> {
    return this.queue;
  }

  async enqueueDocumentIngestion(payload: IngestionJobPayload): Promise<string> {
    const job = await this.queue.add('ingest-document', payload, {
      jobId: `${payload.documentId}-${Date.now()}`,
    });
    await this.refreshQueueMetrics().catch(() => undefined);
    return String(job.id);
  }

  async getJobStatus(jobId: string): Promise<IngestionJobStatus | null> {
    const job = await this.queue.getJob(jobId);
    if (!job) return null;

    const state = await job.getState();
    return {
      jobId: String(job.id),
      state,
      progress: (job.progress as IngestionJobProgress | number) ?? { stage: 'downloading', percent: 0 },
      attemptsMade: job.attemptsMade,
      failedReason: job.failedReason,
      data: job.data,
      timestamp: job.timestamp,
      finishedOn: job.finishedOn,
      processedOn: job.processedOn,
    };
  }

  async refreshQueueMetrics(): Promise<void> {
    const counts = await this.queue.getJobCounts('waiting', 'active', 'delayed', 'failed');
    ingestionQueueDepth.set({ state: 'waiting' }, counts.waiting ?? 0);
    ingestionQueueDepth.set({ state: 'active' }, counts.active ?? 0);
    ingestionQueueDepth.set({ state: 'delayed' }, counts.delayed ?? 0);
    ingestionQueueDepth.set({ state: 'failed' }, counts.failed ?? 0);
  }

  async checkHealth(): Promise<boolean> {
    const pong = await this.connection.ping();
    return pong === 'PONG';
  }

  async close(): Promise<void> {
    await this.queue.close();
    await this.connection.quit();
  }
}
