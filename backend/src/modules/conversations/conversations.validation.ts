import { z } from 'zod';

export const conversationIdParamsSchema = z.object({
  id: z.string().uuid('Invalid conversation ID'),
});

export const listConversationsQuerySchema = z.object({
  courseId: z.string().trim().min(1).max(128).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(20),
  offset: z.coerce.number().int().min(0).default(0),
});

export const renameConversationSchema = z.object({
  title: z.string().trim().min(1, 'Title is required').max(200),
});

export type ListConversationsQuery = z.infer<typeof listConversationsQuerySchema>;
export type RenameConversationInput = z.infer<typeof renameConversationSchema>;
