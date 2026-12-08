import { z } from 'zod';

export const uploadDocumentBodySchema = z.object({
  title: z.string().trim().min(1).max(255).optional(),
  courseId: z.string().trim().min(1).max(128).optional(),
  metadata: z
    .string()
    .optional()
    .transform((val) => {
      if (!val) return {};
      const parsed: unknown = JSON.parse(val);
      if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
        throw new Error('metadata must be a JSON object');
      }
      return parsed as Record<string, unknown>;
    }),
});

export const listDocumentsQuerySchema = z.object({
  courseId: z.string().trim().min(1).max(128).optional(),
  status: z.enum(['QUEUED', 'PROCESSING', 'COMPLETED', 'FAILED']).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(20),
  offset: z.coerce.number().int().min(0).default(0),
});

export const documentIdParamsSchema = z.object({
  id: z.string().uuid('Invalid document ID'),
});

export type UploadDocumentBody = z.infer<typeof uploadDocumentBodySchema>;
export type ListDocumentsQuery = z.infer<typeof listDocumentsQuerySchema>;
