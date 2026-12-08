import OpenAI from 'openai';
import { getEnv } from '../../config/env.js';
import { getLogger } from '../../config/logger.js';
import {
  llmGenerationDurationSeconds,
  openaiErrorsTotal,
  openaiTokenUsageTotal,
} from '../../config/metrics.js';
import type { AuthenticatedUser } from '../../types/common.js';
import { Semaphore } from '../../utils/concurrency.js';
import { ExternalServiceError } from '../../utils/errors.js';
import { isRetryableOpenAIError, withRetry } from '../../utils/retry.js';
import type { ConversationsService } from '../conversations/conversations.service.js';
import type { Citation } from '../conversations/conversations.types.js';
import type { HybridRetrievalService } from '../retrieval/retrieval.service.js';
import { buildRagPrompt, resolveCitationsFromAnswer } from './prompt.builder.js';
import type { RagChatResult } from './rag.types.js';
import type { RagChatInput } from './rag.validation.js';

export interface StreamCallbacks {
  onMetadata: (meta: { conversationId: string; citations: Citation[]; model: string }) => void;
  onDelta: (delta: string) => void;
  onDone: (result: RagChatResult) => void;
}

export class RagService {
  private readonly openai: Pick<OpenAI, 'responses'>;
  private readonly semaphore: Semaphore;

  constructor(
    private readonly retrieval: Pick<HybridRetrievalService, 'hybridSearch'>,
    private readonly conversations: ConversationsService,
    options?: {
      openai?: Pick<OpenAI, 'responses'>;
      maxConcurrency?: number;
    },
  ) {
    const env = getEnv();
    this.semaphore = new Semaphore(options?.maxConcurrency ?? env.OPENAI_MAX_CONCURRENCY);
    this.openai =
      options?.openai ??
      new OpenAI({
        apiKey: env.OPENAI_API_KEY,
        timeout: 60_000,
      });
  }

  async chat(user: AuthenticatedUser, input: RagChatInput): Promise<RagChatResult> {
    const env = getEnv();
    const logger = getLogger();
    const model = input.model ?? env.OPENAI_CHAT_MODEL;
    const maxOutputTokens = input.maxOutputTokens ?? env.OPENAI_MAX_OUTPUT_TOKENS;

    // 1. Ensure conversation exists & verify ownership
    const conversation = await this.conversations.createOrGetConversation({
      user,
      conversationId: input.conversationId,
      courseId: input.courseId,
      initialQuestion: input.question,
    });

    // 2. Load recent conversation history BEFORE appending current user message
    const history = input.conversationId
      ? await this.conversations.getRecentHistory(user, conversation.id, 10)
      : [];

    // 3. Persist user message
    await this.conversations.appendMessage({
      user,
      conversationId: conversation.id,
      role: 'user',
      content: input.question,
    });

    // 4. Retrieve hybrid context (always runs fresh retrieval for current question)
    const searchResult = await this.retrieval.hybridSearch(user, {
      query: input.question,
      courseId: input.courseId ?? conversation.courseId ?? undefined,
      documentIds: input.documentIds,
      topK: input.topK ?? env.RETRIEVAL_TOP_K,
      rerank: input.rerank,
      language: input.language,
    });

    // 5. Build grounded, injection-hardened prompt
    const built = buildRagPrompt({
      question: input.question,
      chunks: searchResult.chunks,
      history,
      config: { maxContextTokens: env.MAX_CONTEXT_TOKENS },
    });

    // 6. Call OpenAI Responses API
    const genStart = process.hrtime.bigint();
    let answer = '';
    let inputTokens = 0;
    let outputTokens = 0;
    let totalTokens = 0;

    if (built.includedChunks.length === 0) {
      answer =
        'I could not find relevant information in the uploaded documents for your organization to answer this question.';
    } else {
      const response = await this.semaphore.run(async () => {
        try {
          return await withRetry(
            () =>
              this.openai.responses.create({
                model,
                instructions: built.instructions,
                input: built.input,
                max_output_tokens: maxOutputTokens,
              }),
            {
              maxAttempts: 3,
              baseDelayMs: 1000,
              maxDelayMs: 10000,
              shouldRetry: isRetryableOpenAIError,
              onRetry: (err, attempt, delayMs) => {
                logger.warn({ attempt, delayMs, status: (err as { status?: number }).status }, 'Retrying OpenAI Responses API call');
              },
            },
          );
        } catch (err) {
          const code = String((err as { status?: number; code?: string }).status ?? (err as { code?: string }).code ?? 'unknown');
          openaiErrorsTotal.inc({ operation: 'responses', code });
          throw new ExternalServiceError('Failed to generate AI answer via OpenAI');
        }
      });

      answer = response.output_text?.trim() || 'No response generated.';
      inputTokens = response.usage?.input_tokens ?? 0;
      outputTokens = response.usage?.output_tokens ?? 0;
      totalTokens = response.usage?.total_tokens ?? inputTokens + outputTokens;

      if (inputTokens > 0) {
        openaiTokenUsageTotal.inc({ model, token_type: 'prompt' }, inputTokens);
      }
      if (outputTokens > 0) {
        openaiTokenUsageTotal.inc({ model, token_type: 'completion' }, outputTokens);
      }
    }

    const generationMs = Math.round(Number(process.hrtime.bigint() - genStart) / 1e6);
    llmGenerationDurationSeconds.observe({ model, streaming: 'false' }, generationMs / 1000);

    // 7. Resolve verified citations & persist assistant message
    const citations = resolveCitationsFromAnswer(answer, built.includedChunks, built.sourceIndexMap);
    const usage = { inputTokens, outputTokens, totalTokens };

    const assistantMessage = await this.conversations.appendMessage({
      user,
      conversationId: conversation.id,
      role: 'assistant',
      content: answer,
      citations,
      tokenUsage: usage,
    });

    return {
      conversationId: conversation.id,
      messageId: assistantMessage.id,
      answer,
      citations,
      model,
      usage,
      timings: {
        ...searchResult.timings,
        generationMs,
      },
    };
  }

  async chatStream(user: AuthenticatedUser, input: RagChatInput, callbacks: StreamCallbacks): Promise<void> {
    const env = getEnv();
    const model = input.model ?? env.OPENAI_CHAT_MODEL;
    const maxOutputTokens = input.maxOutputTokens ?? env.OPENAI_MAX_OUTPUT_TOKENS;

    const conversation = await this.conversations.createOrGetConversation({
      user,
      conversationId: input.conversationId,
      courseId: input.courseId,
      initialQuestion: input.question,
    });

    const history = input.conversationId
      ? await this.conversations.getRecentHistory(user, conversation.id, 10)
      : [];

    await this.conversations.appendMessage({
      user,
      conversationId: conversation.id,
      role: 'user',
      content: input.question,
    });

    const searchResult = await this.retrieval.hybridSearch(user, {
      query: input.question,
      courseId: input.courseId ?? conversation.courseId ?? undefined,
      documentIds: input.documentIds,
      topK: input.topK ?? env.RETRIEVAL_TOP_K,
      rerank: input.rerank,
      language: input.language,
    });

    const built = buildRagPrompt({
      question: input.question,
      chunks: searchResult.chunks,
      history,
      config: { maxContextTokens: env.MAX_CONTEXT_TOKENS },
    });

    const provisionalCitations = built.includedChunks.map((chunk) => ({
      documentId: chunk.documentId,
      documentTitle: chunk.documentTitle,
      document: chunk.originalFilename,
      page: chunk.pageNumber,
      chunkId: chunk.chunkId,
      score: Number(chunk.finalScore.toFixed(6)),
    }));

    callbacks.onMetadata({
      conversationId: conversation.id,
      citations: provisionalCitations,
      model,
    });

    const genStart = process.hrtime.bigint();
    let answer = '';
    let inputTokens = 0;
    let outputTokens = 0;
    let totalTokens = 0;

    if (built.includedChunks.length === 0) {
      answer =
        'I could not find relevant information in the uploaded documents for your organization to answer this question.';
      callbacks.onDelta(answer);
    } else {
      await this.semaphore.run(async () => {
        try {
          const stream = await this.openai.responses.create({
            model,
            instructions: built.instructions,
            input: built.input,
            max_output_tokens: maxOutputTokens,
            stream: true,
          });

          for await (const event of stream) {
            if (event.type === 'response.output_text.delta' && typeof event.delta === 'string') {
              answer += event.delta;
              callbacks.onDelta(event.delta);
            } else if (event.type === 'response.completed' && event.response?.usage) {
              inputTokens = event.response.usage.input_tokens ?? 0;
              outputTokens = event.response.usage.output_tokens ?? 0;
              totalTokens = event.response.usage.total_tokens ?? inputTokens + outputTokens;
            }
          }
        } catch (err) {
          const code = String((err as { status?: number; code?: string }).status ?? (err as { code?: string }).code ?? 'unknown');
          openaiErrorsTotal.inc({ operation: 'responses_stream', code });
          throw new ExternalServiceError('Failed to stream AI answer via OpenAI');
        }
      });

      if (inputTokens > 0) openaiTokenUsageTotal.inc({ model, token_type: 'prompt' }, inputTokens);
      if (outputTokens > 0) openaiTokenUsageTotal.inc({ model, token_type: 'completion' }, outputTokens);
    }

    const generationMs = Math.round(Number(process.hrtime.bigint() - genStart) / 1e6);
    llmGenerationDurationSeconds.observe({ model, streaming: 'true' }, generationMs / 1000);

    const finalAnswer = answer.trim() || 'No response generated.';
    const citations = resolveCitationsFromAnswer(finalAnswer, built.includedChunks, built.sourceIndexMap);
    const usage = { inputTokens, outputTokens, totalTokens };

    const assistantMessage = await this.conversations.appendMessage({
      user,
      conversationId: conversation.id,
      role: 'assistant',
      content: finalAnswer,
      citations,
      tokenUsage: usage,
    });

    callbacks.onDone({
      conversationId: conversation.id,
      messageId: assistantMessage.id,
      answer: finalAnswer,
      citations,
      model,
      usage,
      timings: {
        ...searchResult.timings,
        generationMs,
      },
    });
  }
}
