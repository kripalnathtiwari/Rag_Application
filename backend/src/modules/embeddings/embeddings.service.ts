import OpenAI from 'openai';
import { getEnv } from '../../config/env.js';
import { getLogger } from '../../config/logger.js';
import {
  embeddingDurationSeconds,
  openaiErrorsTotal,
  openaiTokenUsageTotal,
} from '../../config/metrics.js';
import { Semaphore } from '../../utils/concurrency.js';
import { ExternalServiceError, ValidationError } from '../../utils/errors.js';
import { isRetryableOpenAIError, withRetry } from '../../utils/retry.js';
import { countTokens } from '../ingestion/chunker.service.js';
import type { EmbeddingBatchResult, EmbeddingProvider } from './embeddings.types.js';

const MAX_EMBEDDING_INPUT_TOKENS = 8191;
const MAX_BATCH_ITEMS = 64;
const MAX_BATCH_TOKENS = 6000;

export function validateEmbeddingVector(vector: unknown, expectedDimensions: number): number[] {
  if (!Array.isArray(vector) || vector.length !== expectedDimensions) {
    throw new ExternalServiceError(
      `Invalid embedding dimensions: expected ${expectedDimensions}, received ${Array.isArray(vector) ? vector.length : 'non-array'}`,
      'EMBEDDING_VALIDATION_ERROR',
    );
  }
  for (let i = 0; i < vector.length; i++) {
    if (typeof vector[i] !== 'number' || !Number.isFinite(vector[i])) {
      throw new ExternalServiceError('Embedding vector contains non-finite values', 'EMBEDDING_VALIDATION_ERROR');
    }
  }
  return vector as number[];
}

export class OpenAIEmbeddingService implements EmbeddingProvider {
  private readonly client: Pick<OpenAI, 'embeddings'>;
  private readonly model: string;
  private readonly dimensions: number;
  private readonly semaphore: Semaphore;

  constructor(options?: {
    client?: Pick<OpenAI, 'embeddings'>;
    model?: string;
    dimensions?: number;
    maxConcurrency?: number;
  }) {
    const env = getEnv();
    this.model = options?.model ?? env.OPENAI_EMBEDDING_MODEL;
    this.dimensions = options?.dimensions ?? env.EMBEDDING_DIMENSIONS;
    this.semaphore = new Semaphore(options?.maxConcurrency ?? env.OPENAI_MAX_CONCURRENCY);
    this.client =
      options?.client ??
      new OpenAI({
        apiKey: env.OPENAI_API_KEY,
        timeout: 30_000,
      });
  }

  getModelInfo(): { model: string; dimensions: number } {
    return { model: this.model, dimensions: this.dimensions };
  }

  async embedQuery(text: string): Promise<number[]> {
    const trimmed = text.trim();
    if (!trimmed) {
      throw new ValidationError('Query text for embedding cannot be empty');
    }
    const result = await this.embedTextsInternal([trimmed], 'query');
    return result.embeddings[0]!;
  }

  async embedTexts(texts: string[]): Promise<EmbeddingBatchResult> {
    if (texts.length === 0) {
      return {
        embeddings: [],
        model: this.model,
        dimensions: this.dimensions,
        totalTokens: 0,
      };
    }
    return this.embedTextsInternal(texts, 'batch');
  }

  private async embedTextsInternal(texts: string[], type: 'query' | 'batch'): Promise<EmbeddingBatchResult> {
    const logger = getLogger();

    // Validate individual token limits before sending
    const tokenCounts = texts.map((t) => {
      const tokens = countTokens(t);
      if (tokens > MAX_EMBEDDING_INPUT_TOKENS) {
        throw new ValidationError(
          `Input exceeds embedding token limit (${tokens} > ${MAX_EMBEDDING_INPUT_TOKENS})`,
        );
      }
      return tokens;
    });

    // Partition into token-bounded batches
    const batches: string[][] = [];
    let currentBatch: string[] = [];
    let currentTokens = 0;

    for (let i = 0; i < texts.length; i++) {
      const text = texts[i]!;
      const tokens = tokenCounts[i]!;
      if (
        currentBatch.length > 0 &&
        (currentBatch.length >= MAX_BATCH_ITEMS || currentTokens + tokens > MAX_BATCH_TOKENS)
      ) {
        batches.push(currentBatch);
        currentBatch = [];
        currentTokens = 0;
      }
      currentBatch.push(text);
      currentTokens += tokens;
    }
    if (currentBatch.length > 0) {
      batches.push(currentBatch);
    }

    const allEmbeddings: number[][] = [];
    let totalTokens = 0;

    for (const batch of batches) {
      const batchResponse = await this.semaphore.run(async () => {
        const start = process.hrtime.bigint();
        try {
          const response = await withRetry(
            () =>
              this.client.embeddings.create({
                model: this.model,
                input: batch,
                dimensions: this.dimensions,
              }),
            {
              maxAttempts: 4,
              baseDelayMs: 1000,
              maxDelayMs: 15000,
              shouldRetry: isRetryableOpenAIError,
              onRetry: (err, attempt, delayMs) => {
                logger.warn({ attempt, delayMs, status: (err as { status?: number }).status }, 'Retrying OpenAI embedding call');
              },
            },
          );

          const durationSec = Number(process.hrtime.bigint() - start) / 1e9;
          embeddingDurationSeconds.observe({ model: this.model, type }, durationSec);

          const usedTokens = response.usage?.total_tokens ?? 0;
          if (usedTokens > 0) {
            openaiTokenUsageTotal.inc({ model: this.model, token_type: 'embedding' }, usedTokens);
          }

          return response;
        } catch (err) {
          const code = String((err as { status?: number; code?: string }).status ?? (err as { code?: string }).code ?? 'unknown');
          openaiErrorsTotal.inc({ operation: 'embeddings', code });
          throw new ExternalServiceError('Failed to generate embeddings via OpenAI');
        }
      });

      const sorted = [...batchResponse.data].sort((a, b) => a.index - b.index);
      if (sorted.length !== batch.length) {
        throw new ExternalServiceError('OpenAI returned mismatched embedding count', 'EMBEDDING_VALIDATION_ERROR');
      }

      for (const item of sorted) {
        allEmbeddings.push(validateEmbeddingVector(item.embedding, this.dimensions));
      }
      totalTokens += batchResponse.usage?.total_tokens ?? 0;
    }

    return {
      embeddings: allEmbeddings,
      model: this.model,
      dimensions: this.dimensions,
      totalTokens,
    };
  }
}
