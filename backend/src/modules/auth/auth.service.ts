import { createHash, randomUUID } from 'node:crypto';
import bcrypt from 'bcryptjs';
import jwt, { type SignOptions } from 'jsonwebtoken';
import { getEnv } from '../../config/env.js';
import { recordAuditLog } from '../../utils/audit.js';
import { ConflictError, UnauthorizedError, ValidationError } from '../../utils/errors.js';
import type { AuthRepository } from './auth.repository.js';
import type { AuthResult, AuthTokens, JwtAccessPayload, JwtRefreshPayload } from './auth.types.js';
import type { CreateTenantUserInput, LoginInput, RegisterInput } from './auth.validation.js';

const BCRYPT_ROUNDS = 12;

export function hashToken(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}

export function parseDurationToMs(duration: string): number {
  const match = /^(\d+)([smhd])$/.exec(duration.trim());
  if (!match) {
    return 7 * 24 * 60 * 60 * 1000;
  }
  const value = Number(match[1]);
  const unit = match[2];
  const multipliers: Record<string, number> = {
    s: 1000,
    m: 60 * 1000,
    h: 60 * 60 * 1000,
    d: 24 * 60 * 60 * 1000,
  };
  return value * (multipliers[unit!] ?? 1000);
}

export class AuthService {
  constructor(private readonly repo: AuthRepository) {}

  async register(input: RegisterInput, ipAddress?: string): Promise<AuthResult> {
    const passwordHash = await bcrypt.hash(input.password, BCRYPT_ROUNDS);

    let created;
    try {
      created = await this.repo.createTenantWithAdmin({
        tenantName: input.tenantName,
        email: input.email,
        passwordHash,
      });
    } catch (err: unknown) {
      if (typeof err === 'object' && err !== null && 'code' in err && (err as { code?: string }).code === '23505') {
        throw new ConflictError('An account with this email already exists');
      }
      throw err;
    }

    const tokens = await this.issueTokenPair({
      userId: created.user.id,
      tenantId: created.tenant.id,
      email: created.user.email,
      role: created.user.role,
    });

    await recordAuditLog({
      tenantId: created.tenant.id,
      userId: created.user.id,
      action: 'auth.register',
      resourceType: 'tenant',
      resourceId: created.tenant.id,
      ipAddress,
      metadata: { role: created.user.role },
    }).catch(() => undefined);

    return {
      user: {
        id: created.user.id,
        tenantId: created.tenant.id,
        email: created.user.email,
        role: created.user.role,
      },
      tenant: {
        id: created.tenant.id,
        name: created.tenant.name,
      },
      tokens,
    };
  }

  async createUserInTenant(
    tenantId: string,
    actorUserId: string,
    input: CreateTenantUserInput,
    ipAddress?: string,
  ) {
    const passwordHash = await bcrypt.hash(input.password, BCRYPT_ROUNDS);
    let user;
    try {
      user = await this.repo.createUserInTenant({
        tenantId,
        email: input.email,
        passwordHash,
        role: input.role,
        courseIds: input.courseIds,
      });
    } catch (err: unknown) {
      if (typeof err === 'object' && err !== null && 'code' in err && (err as { code?: string }).code === '23505') {
        throw new ConflictError('A user with this email already exists in this tenant');
      }
      throw err;
    }

    await recordAuditLog({
      tenantId,
      userId: actorUserId,
      action: 'auth.create_user',
      resourceType: 'user',
      resourceId: user.id,
      ipAddress,
      metadata: { role: user.role, courseIds: input.courseIds ?? [] },
    }).catch(() => undefined);

    return {
      id: user.id,
      tenantId: user.tenant_id,
      email: user.email,
      role: user.role,
      courseIds: input.courseIds ?? [],
    };
  }

  async login(input: LoginInput, ipAddress?: string): Promise<AuthResult> {
    const candidates = await this.repo.findUsersByEmail(input.email, input.tenantId);

    if (candidates.length === 0) {
      throw new UnauthorizedError('Invalid email or password');
    }
    if (candidates.length > 1) {
      throw new ValidationError('Multiple organizations match this email; please provide tenantId');
    }

    const user = candidates[0]!;
    const validPassword = await bcrypt.compare(input.password, user.password_hash);
    if (!validPassword) {
      await recordAuditLog({
        tenantId: user.tenant_id,
        userId: user.id,
        action: 'auth.login_failed',
        resourceType: 'user',
        resourceId: user.id,
        ipAddress,
      }).catch(() => undefined);
      throw new UnauthorizedError('Invalid email or password');
    }

    const tokens = await this.issueTokenPair({
      userId: user.id,
      tenantId: user.tenant_id,
      email: user.email,
      role: user.role,
    });

    await recordAuditLog({
      tenantId: user.tenant_id,
      userId: user.id,
      action: 'auth.login',
      resourceType: 'user',
      resourceId: user.id,
      ipAddress,
    }).catch(() => undefined);

    return {
      user: {
        id: user.id,
        tenantId: user.tenant_id,
        email: user.email,
        role: user.role,
      },
      tokens,
    };
  }

  async refresh(refreshToken: string, ipAddress?: string): Promise<AuthTokens> {
    const env = getEnv();
    const refreshSecret = env.JWT_REFRESH_SECRET ?? env.JWT_SECRET;

    let payload: JwtRefreshPayload;
    try {
      const decoded = jwt.verify(refreshToken, refreshSecret, { algorithms: ['HS256'] });
      if (typeof decoded !== 'object' || decoded === null || (decoded as JwtRefreshPayload).type !== 'refresh') {
        throw new UnauthorizedError('Invalid refresh token');
      }
      payload = decoded as JwtRefreshPayload;
    } catch {
      throw new UnauthorizedError('Invalid or expired refresh token');
    }

    const tokenHash = hashToken(refreshToken);
    const stored = await this.repo.findActiveRefreshToken(tokenHash);
    if (!stored || stored.tenant_id !== payload.tenantId || stored.user_id !== payload.sub) {
      throw new UnauthorizedError('Refresh token has been revoked or expired');
    }

    const user = await this.repo.findUserById(stored.tenant_id, stored.user_id);
    if (!user) {
      throw new UnauthorizedError('User no longer exists');
    }

    // Rotate refresh token
    await this.repo.revokeRefreshToken(tokenHash);

    const newTokens = await this.issueTokenPair({
      userId: user.id,
      tenantId: user.tenant_id,
      email: user.email,
      role: user.role,
    });

    await recordAuditLog({
      tenantId: user.tenant_id,
      userId: user.id,
      action: 'auth.refresh',
      resourceType: 'refresh_token',
      resourceId: stored.id,
      ipAddress,
    }).catch(() => undefined);

    return newTokens;
  }

  async logout(refreshToken: string, actor?: { tenantId: string; userId: string }, ipAddress?: string): Promise<void> {
    const tokenHash = hashToken(refreshToken);
    await this.repo.revokeRefreshToken(tokenHash);

    if (actor) {
      await recordAuditLog({
        tenantId: actor.tenantId,
        userId: actor.userId,
        action: 'auth.logout',
        resourceType: 'refresh_token',
        ipAddress,
      }).catch(() => undefined);
    }
  }

  verifyAccessToken(token: string): JwtAccessPayload {
    const env = getEnv();
    try {
      const decoded = jwt.verify(token, env.JWT_SECRET, { algorithms: ['HS256'] });
      if (
        typeof decoded !== 'object' ||
        decoded === null ||
        (decoded as JwtAccessPayload).type !== 'access' ||
        typeof (decoded as JwtAccessPayload).sub !== 'string' ||
        typeof (decoded as JwtAccessPayload).tenantId !== 'string'
      ) {
        throw new UnauthorizedError('Invalid access token');
      }
      return decoded as JwtAccessPayload;
    } catch {
      throw new UnauthorizedError('Invalid or expired access token');
    }
  }

  private async issueTokenPair(params: {
    userId: string;
    tenantId: string;
    email: string;
    role: 'admin' | 'member' | 'viewer';
  }): Promise<AuthTokens> {
    const env = getEnv();
    const refreshSecret = env.JWT_REFRESH_SECRET ?? env.JWT_SECRET;
    const jti = randomUUID();

    const accessPayload: JwtAccessPayload = {
      sub: params.userId,
      tenantId: params.tenantId,
      email: params.email,
      role: params.role,
      type: 'access',
    };

    const refreshPayload: JwtRefreshPayload = {
      sub: params.userId,
      tenantId: params.tenantId,
      jti,
      type: 'refresh',
    };

    const accessToken = jwt.sign(accessPayload, env.JWT_SECRET, {
      algorithm: 'HS256',
      expiresIn: env.JWT_ACCESS_EXPIRES_IN as SignOptions['expiresIn'],
    });

    const refreshToken = jwt.sign(refreshPayload, refreshSecret, {
      algorithm: 'HS256',
      expiresIn: env.JWT_REFRESH_EXPIRES_IN as SignOptions['expiresIn'],
    });

    const expiresAt = new Date(Date.now() + parseDurationToMs(env.JWT_REFRESH_EXPIRES_IN));

    await this.repo.storeRefreshToken({
      id: jti,
      tenantId: params.tenantId,
      userId: params.userId,
      tokenHash: hashToken(refreshToken),
      expiresAt,
    });

    return {
      accessToken,
      refreshToken,
      expiresIn: env.JWT_ACCESS_EXPIRES_IN,
    };
  }
}
