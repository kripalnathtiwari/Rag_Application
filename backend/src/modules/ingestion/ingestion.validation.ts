import { z } from 'zod';

export const jobIdParamsSchema = z.object({
  jobId: z.string().min(1, 'jobId is required').max(200),
});
