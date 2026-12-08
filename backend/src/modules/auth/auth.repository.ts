import { timedQuery, withAuthLookupContext, withTenantContext } from '../../database/pool.js';
import type { UserRole } from '../../types/common.js';
import type { RefreshTokenRecord, TenantRecord, UserRecord } from './auth.types.js';

export interface AuthRepository {
  createTenantWithAdmin(input: {
    tenantName: string;
    email: string;
    passwordHash: string;
  }): Promise<{ tenant: TenantRecord; user: UserRecord }>;
  createUserInTenant(input: {
    tenantId: string;
    email: string;
    passwordHash: string;
    role: UserRole;
    courseIds?: string[];
  }): Promise<UserRecord>;
  findUsersByEmail(email: string, tenantId?: string): Promise<UserRecord[]>;
  findUserById(tenantId: string, userId: string): Promise<UserRecord | null>;
  getUserCourseIds(tenantId: string, userId: string): Promise<string[]>;
  storeRefreshToken(input: {
    id: string;
    tenantId: string;
    userId: string;
    tokenHash: string;
    expiresAt: Date;
  }): Promise<void>;
  findActiveRefreshToken(tokenHash: string): Promise<RefreshTokenRecord | null>;
  revokeRefreshToken(tokenHash: string): Promise<boolean>;
}

export class PostgresAuthRepository implements AuthRepository {
  async createTenantWithAdmin(input: {
    tenantName: string;
    email: string;
    passwordHash: string;
  }): Promise<{ tenant: TenantRecord; user: UserRecord }> {
    return withAuthLookupContext(async (client) => {
      const tenantRes = await timedQuery<TenantRecord>(
        client,
        'auth_create_tenant',
        `INSERT INTO tenants (name) VALUES ($1) RETURNING id, name, created_at`,
        [input.tenantName],
      );
      const tenant = tenantRes.rows[0]!;

      const userRes = await timedQuery<UserRecord>(
        client,
        'auth_create_admin_user',
        `INSERT INTO users (tenant_id, email, password_hash, role)
         VALUES ($1, lower($2), $3, 'admin')
         RETURNING id, tenant_id, email, password_hash, role, created_at`,
        [tenant.id, input.email, input.passwordHash],
      );
      return { tenant, user: userRes.rows[0]! };
    });
  }

  async createUserInTenant(input: {
    tenantId: string;
    email: string;
    passwordHash: string;
    role: UserRole;
    courseIds?: string[];
  }): Promise<UserRecord> {
    return withTenantContext({ tenantId: input.tenantId }, async (client) => {
      const userRes = await timedQuery<UserRecord>(
        client,
        'auth_create_user',
        `INSERT INTO users (tenant_id, email, password_hash, role)
         VALUES ($1, lower($2), $3, $4)
         RETURNING id, tenant_id, email, password_hash, role, created_at`,
        [input.tenantId, input.email, input.passwordHash, input.role],
      );
      const user = userRes.rows[0]!;

      if (input.courseIds && input.courseIds.length > 0) {
        const uniqueCourseIds = [...new Set(input.courseIds)];
        for (const courseId of uniqueCourseIds) {
          await timedQuery(
            client,
            'auth_assign_course_permission',
            `INSERT INTO user_course_permissions (tenant_id, user_id, course_id)
             VALUES ($1, $2, $3)
             ON CONFLICT (tenant_id, user_id, course_id) DO NOTHING`,
            [input.tenantId, user.id, courseId],
          );
        }
      }

      return user;
    });
  }

  async findUsersByEmail(email: string, tenantId?: string): Promise<UserRecord[]> {
    return withAuthLookupContext(async (client) => {
      if (tenantId) {
        const res = await timedQuery<UserRecord>(
          client,
          'auth_find_user_by_email_tenant',
          `SELECT id, tenant_id, email, password_hash, role, created_at
           FROM users
           WHERE lower(email) = lower($1) AND tenant_id = $2`,
          [email, tenantId],
        );
        return res.rows;
      }

      const res = await timedQuery<UserRecord>(
        client,
        'auth_find_users_by_email',
        `SELECT id, tenant_id, email, password_hash, role, created_at
         FROM users
         WHERE lower(email) = lower($1)`,
        [email],
      );
      return res.rows;
    });
  }

  async findUserById(tenantId: string, userId: string): Promise<UserRecord | null> {
    return withTenantContext({ tenantId, userId }, async (client) => {
      const res = await timedQuery<UserRecord>(
        client,
        'auth_find_user_by_id',
        `SELECT id, tenant_id, email, password_hash, role, created_at
         FROM users
         WHERE id = $1 AND tenant_id = $2`,
        [userId, tenantId],
      );
      return res.rows[0] ?? null;
    });
  }

  async getUserCourseIds(tenantId: string, userId: string): Promise<string[]> {
    return withTenantContext({ tenantId, userId }, async (client) => {
      const res = await timedQuery<{ course_id: string }>(
        client,
        'auth_get_user_courses',
        `SELECT course_id FROM user_course_permissions WHERE tenant_id = $1 AND user_id = $2`,
        [tenantId, userId],
      );
      return res.rows.map((r) => r.course_id);
    });
  }

  async storeRefreshToken(input: {
    id: string;
    tenantId: string;
    userId: string;
    tokenHash: string;
    expiresAt: Date;
  }): Promise<void> {
    await withTenantContext({ tenantId: input.tenantId, userId: input.userId }, async (client) => {
      await timedQuery(
        client,
        'auth_store_refresh_token',
        `INSERT INTO refresh_tokens (id, tenant_id, user_id, token_hash, expires_at)
         VALUES ($1, $2, $3, $4, $5)`,
        [input.id, input.tenantId, input.userId, input.tokenHash, input.expiresAt],
      );
    });
  }

  async findActiveRefreshToken(tokenHash: string): Promise<RefreshTokenRecord | null> {
    return withAuthLookupContext(async (client) => {
      const res = await timedQuery<RefreshTokenRecord>(
        client,
        'auth_find_refresh_token',
        `SELECT id, tenant_id, user_id, token_hash, expires_at, revoked_at, created_at
         FROM refresh_tokens
         WHERE token_hash = $1 AND revoked_at IS NULL AND expires_at > now()`,
        [tokenHash],
      );
      return res.rows[0] ?? null;
    });
  }

  async revokeRefreshToken(tokenHash: string): Promise<boolean> {
    return withAuthLookupContext(async (client) => {
      const res = await timedQuery(
        client,
        'auth_revoke_refresh_token',
        `UPDATE refresh_tokens
         SET revoked_at = now()
         WHERE token_hash = $1 AND revoked_at IS NULL`,
        [tokenHash],
      );
      return (res.rowCount ?? 0) > 0;
    });
  }
}
