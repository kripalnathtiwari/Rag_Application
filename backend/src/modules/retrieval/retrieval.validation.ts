import { z } from 'zod';

export const ALLOWED_FTS_LANGUAGES = [
  'simple',
  'english',
  'spanish',
  'french',
  'german',
  'portuguese',
  'italian',
  'dutch',
  'russian',
  'turkish',
  'swedish',
  'norwegian',
  'danish',
  'finnish',
] as const;

export const searchRequestSchema = z.object({
  query: z.string().trim().min(1, 'Search query is required').max(2000),
  courseId: z.string().trim().min(1).max(128).optional(),
  documentIds: z.array(z.string().uuid()).max(50).optional(),
  topK: z.coerce.number().int().min(1).max(50).optional(),
  candidates: z.coerce.number().int().min(1).max(200).optional(),
  rrfK: z.coerce.number().int().min(1).max(500).optional(),
  language: z.enum(ALLOWED_FTS_LANGUAGES).optional(),
  rerank: z.boolean().optional(),
});

export type SearchRequestInput = z.infer<typeof searchRequestSchema>;
