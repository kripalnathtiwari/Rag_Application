import { describe, expect, it, beforeEach, vi } from 'vitest';
import request from 'supertest';
import jwt from 'jsonwebtoken';
import { resetEnvCache } from '../../src/config/env.js';
import { createApp } from '../../src/app.js';
import { AuthService } from '../../src/modules/auth/auth.service.js';
import type { AuthRepository } from '../../src/modules/auth/auth.repository.js';
import type { RefreshTokenRecord, TenantRecord, UserRecord } from '../../src/modules/auth/auth.types.js';
import { resolveCourseAccess } from '../../src/middleware/authorize.js';

function setupTestEnv() {
  Object.assign(process.env, {
    NODE_ENV: 'test',
    PORT: '3000',
    LOG_LEVEL: 'silent',
    DATABASE_URL: 'postgresql://postgres:postgres@localhost:5432/hybrid_rag',
    REDIS_URL: 'redis://localhost:6379',
    OPENAI_API_KEY: 'sk-test-key',
    JWT_SECRET: 'test-jwt-secret-key-with-at-least-32-chars',
    JWT_REFRESH_SECRET: 'test-refresh-secret-with-at-least-32-chars',
    CORS_ORIGIN: 'http://localhost:5173',
    R2_ACCOUNT_ID: 'acct',
    R2_ACCESS_KEY_ID: 'key',
    R2_SECRET_ACCESS_KEY: 'secret',
    R2_BUCKET: 'bucket',
    R2_ENDPOINT: 'https://acct.r2.cloudflarestorage.com',
  });
  resetEnvCache();
}

function createInMemoryAuthRepo(): AuthRepository {
  const tenants: TenantRecord[] = [];
  const users: UserRecord[] = [];
  const refreshTokens: RefreshTokenRecord[] = [];
  const coursePermissions = new Map<string, string[]>();

  return {
    async createTenantWithAdmin({ tenantName, email, passwordHash }) {
      const tenant: TenantRecord = {
        id: '11111111-1111-4111-8111-111111111111',
        name: tenantName,
        created_at: new Date(),
      };
      const user: UserRecord = {
        id: '22222222-2222-4222-8222-222222222222',
        tenant_id: tenant.id,
        email: email.toLowerCase(),
        password_hash: passwordHash,
        role: 'admin',
        created_at: new Date(),
      };
      tenants.push(tenant);
      users.push(user);
      return { tenant, user };
    },
    async createUserInTenant({ tenantId, email, passwordHash, role, courseIds }) {
      const user: UserRecord = {
        id: '33333333-3333-4333-8333-333333333333',
        tenant_id: tenantId,
        email: email.toLowerCase(),
        password_hash: passwordHash,
        role,
        created_at: new Date(),
      };
      users.push(user);
      if (courseIds?.length) {
        coursePermissions.set(`${tenantId}:${user.id}`, courseIds);
      }
      return user;
    },
    async findUsersByEmail(email, tenantId) {
      return users.filter(
        (u) => u.email === email.toLowerCase() && (!tenantId || u.tenant_id === tenantId),
      );
    },
    async findUserById(tenantId, userId) {
      return users.find((u) => u.tenant_id === tenantId && u.id === userId) ?? null;
    },
    async getUserCourseIds(tenantId, userId) {
      return coursePermissions.get(`${tenantId}:${userId}`) ?? [];
    },
    async storeRefreshToken({ id, tenantId, userId, tokenHash, expiresAt }) {
      refreshTokens.push({
        id,
        tenant_id: tenantId,
        user_id: userId,
        token_hash: tokenHash,
        expires_at: expiresAt,
        revoked_at: null,
        created_at: new Date(),
      });
    },
    async findActiveRefreshToken(tokenHash) {
      return (
        refreshTokens.find(
          (t) => t.token_hash === tokenHash && t.revoked_at === null && t.expires_at > new Date(),
        ) ?? null
      );
    },
    async revokeRefreshToken(tokenHash) {
      const found = refreshTokens.find((t) => t.token_hash === tokenHash && t.revoked_at === null);
      if (!found) return false;
      found.revoked_at = new Date();
      return true;
    },
  };
}

describe('Phase 3: Authentication & Multi-Tenant Authorization', () => {
  beforeEach(() => {
    setupTestEnv();
  });

  it('registers tenant + admin user, logs in, rotates refresh token, and logs out', async () => {
    const repo = createInMemoryAuthRepo();
    const authService = new AuthService(repo);
    const app = createApp({ authService });

    const regRes = await request(app).post('/api/v1/auth/register').send({
      email: 'Admin@Example.com',
      password: 'StrongPassword123!',
      tenantName: 'Acme Corp',
    });

    expect(regRes.status).toBe(201);
    expect(regRes.body.success).toBe(true);
    expect(regRes.body.data.user.role).toBe('admin');
    expect(regRes.body.data.user.email).toBe('admin@example.com');
    expect(regRes.body.data.tokens.accessToken).toBeTruthy();

    const loginRes = await request(app).post('/api/v1/auth/login').send({
      email: 'admin@example.com',
      password: 'StrongPassword123!',
    });
    expect(loginRes.status).toBe(200);
    const { refreshToken } = loginRes.body.data.tokens;

    const refreshRes = await request(app).post('/api/v1/auth/refresh').send({ refreshToken });
    expect(refreshRes.status).toBe(200);
    expect(refreshRes.body.data.tokens.refreshToken).not.toBe(refreshToken);

    // Reusing old rotated refresh token must fail
    const reuseRes = await request(app).post('/api/v1/auth/refresh').send({ refreshToken });
    expect(reuseRes.status).toBe(401);

    // Logout revokes new refresh token
    const newRefresh = refreshRes.body.data.tokens.refreshToken;
    const logoutRes = await request(app).post('/api/v1/auth/logout').send({ refreshToken: newRefresh });
    expect(logoutRes.status).toBe(200);

    const afterLogoutRes = await request(app).post('/api/v1/auth/refresh').send({ refreshToken: newRefresh });
    expect(afterLogoutRes.status).toBe(401);
  });

  it('rejects wrong password, invalid JWT, and expired JWT', async () => {
    const repo = createInMemoryAuthRepo();
    const authService = new AuthService(repo);
    const app = createApp({ authService });

    await request(app).post('/api/v1/auth/register').send({
      email: 'owner@acme.com',
      password: 'StrongPassword123!',
      tenantName: 'Acme',
    });

    const badLogin = await request(app).post('/api/v1/auth/login').send({
      email: 'owner@acme.com',
      password: 'WrongPassword!',
    });
    expect(badLogin.status).toBe(401);

    expect(() => authService.verifyAccessToken('not-a-jwt')).toThrow(/Invalid or expired access token/);

    const expired = jwt.sign(
      { sub: 'u1', tenantId: 't1', email: 'a@b.com', role: 'admin', type: 'access' },
      process.env.JWT_SECRET!,
      { expiresIn: -10 },
    );
    expect(() => authService.verifyAccessToken(expired)).toThrow(/Invalid or expired access token/);
  });

  it('enforces course-level access restrictions for non-admin users', async () => {
    const mockRepo = {
      getUserCourseIds: vi.fn().mockResolvedValue(['course-alpha']),
    };

    const allowed = await resolveCourseAccess(
      mockRepo,
      { userId: 'u1', tenantId: 't1', email: 'm@acme.com', role: 'member' },
      'course-alpha',
    );
    expect(allowed).toEqual({ restricted: true, allowedCourseIds: ['course-alpha'] });

    await expect(
      resolveCourseAccess(
        mockRepo,
        { userId: 'u1', tenantId: 't1', email: 'm@acme.com', role: 'member' },
        'course-beta',
      ),
    ).rejects.toThrow(/Access denied/);

    // Admins bypass course restriction within their tenant
    const adminDecision = await resolveCourseAccess(
      mockRepo,
      { userId: 'a1', tenantId: 't1', email: 'a@acme.com', role: 'admin' },
      'course-beta',
    );
    expect(adminDecision).toEqual({ restricted: false, allowedCourseIds: null });
  });
});
