export type UserRole = 'admin' | 'member' | 'viewer';

export interface AuthenticatedUser {
  userId: string;
  tenantId: string;
  email: string;
  role: UserRole;
  courseIds?: string[];
}

export interface TenantContext {
  tenantId: string;
  userId: string;
  role: UserRole;
}

export interface ApiSuccessResponse<T> {
  success: true;
  data: T;
  meta?: Record<string, unknown>;
}

export interface ApiErrorResponse {
  success: false;
  error: {
    code: string;
    message: string;
    details?: unknown;
    requestId?: string;
  };
}
