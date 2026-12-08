import { z } from 'zod';

export const registerSchema = z.object({
  email: z.string().trim().email('Valid email is required').max(254),
  password: z
    .string()
    .min(8, 'Password must be at least 8 characters')
    .max(128, 'Password must be at most 128 characters'),
  tenantName: z.string().trim().min(2, 'Tenant name must be at least 2 characters').max(120),
});

export const createTenantUserSchema = z.object({
  email: z.string().trim().email('Valid email is required').max(254),
  password: z.string().min(8).max(128),
  role: z.enum(['admin', 'member', 'viewer']).default('member'),
  courseIds: z.array(z.string().trim().min(1).max(128)).max(100).optional(),
});

export const loginSchema = z.object({
  email: z.string().trim().email('Valid email is required'),
  password: z.string().min(1, 'Password is required'),
  tenantId: z.string().uuid('tenantId must be a valid UUID').optional(),
});

export const refreshSchema = z.object({
  refreshToken: z.string().min(1, 'refreshToken is required'),
});

export const logoutSchema = z.object({
  refreshToken: z.string().min(1, 'refreshToken is required'),
});

export type RegisterInput = z.infer<typeof registerSchema>;
export type CreateTenantUserInput = z.infer<typeof createTenantUserSchema>;
export type LoginInput = z.infer<typeof loginSchema>;
export type RefreshInput = z.infer<typeof refreshSchema>;
export type LogoutInput = z.infer<typeof logoutSchema>;
