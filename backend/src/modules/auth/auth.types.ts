import type { UserRole } from '../../types/common.js';

export interface UserRecord {
  id: string;
  tenant_id: string;
  email: string;
  password_hash: string;
  role: UserRole;
  created_at: Date;
}

export interface TenantRecord {
  id: string;
  name: string;
  created_at: Date;
}

export interface RefreshTokenRecord {
  id: string;
  tenant_id: string;
  user_id: string;
  token_hash: string;
  expires_at: Date;
  revoked_at: Date | null;
  created_at: Date;
}

export interface JwtAccessPayload {
  sub: string;
  tenantId: string;
  email: string;
  role: UserRole;
  type: 'access';
}

export interface JwtRefreshPayload {
  sub: string;
  tenantId: string;
  jti: string;
  type: 'refresh';
}

export interface AuthTokens {
  accessToken: string;
  refreshToken: string;
  expiresIn: string;
}

export interface AuthResult {
  user: {
    id: string;
    tenantId: string;
    email: string;
    role: UserRole;
  };
  tenant?: {
    id: string;
    name: string;
  };
  tokens: AuthTokens;
}
