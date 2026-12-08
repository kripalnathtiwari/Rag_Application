import { z } from 'zod';
import { ALLOWED_FTS_LANGUAGES } from '../retrieval/retrieval.validation.js';

export const ragChatSchema = z.object({
  question: z.string().trim().min(1, 'Question is required').max(4000),
  conversationId: z.string().uuid('Invalid conversationId').optional(),
  courseId: z.string().trim().min(1).max(128).optional(),
  documentIds: z.array(z.string().uuid()).max(50).optional(),
  topK: z.coerce.number().int().min(1).max(30).optional(),
  rerank: z.boolean().optional(),
  language: z.enum(ALLOWED_FTS_LANGUAGES).optional(),
  model: z.string().trim().min(1).max(100).optional(),
  maxOutputTokens: z.coerce.number().int().min(64).max(8192).optional(),
  stream: z.boolean().optional().default(false),
});

export type RagChatInput = z.infer<typeof ragChatSchema>;
