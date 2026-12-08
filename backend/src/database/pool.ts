import { Pool, type PoolClient, type QueryResult, type QueryResultRow } from 'pg';
import { getEnv } from '../config/env.js';
import { getLogger } from '../config/logger.js';
import { dbQueryDurationSeconds } from '../config/metrics.js';
import type { TenantContext } from '../types/common.js';

let pool: Pool | null = null;
let hasAppRole: boolean | null = null;

export function getPool(): Pool {
  if (!pool) {
    const env = getEnv();
    const logger = getLogger();
    const useSsl = env.DB_SSL || /sslmode=(require|verify-ca|verify-full)/i.test(env.DATABASE_URL);

    pool = new Pool({
      connectionString: env.DATABASE_URL,
      max: env.DB_POOL_MAX,
      idleTimeoutMillis: 30_000,
      connectionTimeoutMillis: 15_000,
      keepAlive: true,
      ssl: useSsl ? { rejectUnauthorized: false } : false,
    });

    pool.on('error', (err) => {
      logger.error({ err }, 'Unexpected PostgreSQL pool error');
    });
  }
  return pool;
}

export async function closePool(): Promise<void> {
  if (pool) {
    await pool.end();
    pool = null;
    hasAppRole = null;
  }
}

export async function checkDatabaseHealth(): Promise<boolean> {
  const start = process.hrtime.bigint();
  try {
    await getPool().query('SELECT 1');
    return true;
  } finally {
    const durationSec = Number(process.hrtime.bigint() - start) / 1e9;
    dbQueryDurationSeconds.observe({ operation: 'health_check' }, durationSec);
  }
}

export async function timedQuery<T extends QueryResultRow = QueryResultRow>(
  client: Pool | PoolClient,
  operation: string,
  text: string,
  params?: unknown[],
): Promise<QueryResult<T>> {
  const start = process.hrtime.bigint();
  try {
    return await client.query<T>(text, params);
  } finally {
    const durationSec = Number(process.hrtime.bigint() - start) / 1e9;
    dbQueryDurationSeconds.observe({ operation }, durationSec);
  }
}

async function detectAppRole(client: PoolClient): Promise<boolean> {
  if (hasAppRole !== null) {
    return hasAppRole;
  }
  try {
    await client.query('SAVEPOINT sp_detect_app_role');
    await client.query('SET LOCAL ROLE hybrid_rag_app');
    await client.query('RESET ROLE');
    await client.query('RELEASE SAVEPOINT sp_detect_app_role');
    hasAppRole = true;
  } catch {
    await client.query('ROLLBACK TO SAVEPOINT sp_detect_app_role').catch(() => undefined);
    hasAppRole = false;
  }
  return hasAppRole;
}

export async function withTransaction<T>(fn: (client: PoolClient) => Promise<T>): Promise<T> {
  const client = await getPool().connect();
  try {
    await client.query('BEGIN');
    const result = await fn(client);
    await client.query('COMMIT');
    return result;
  } catch (err) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw err;
  } finally {
    client.release();
  }
}

/**
 * Executes database work inside a transaction with transaction-scoped RLS context.
 * Uses `set_config(..., true)` so context is automatically cleared when the transaction ends.
 */
export async function withTenantContext<T>(
  ctx: Pick<TenantContext, 'tenantId'> & { userId?: string | null },
  fn: (client: PoolClient) => Promise<T>,
): Promise<T> {
  return withTransaction(async (client) => {
    const useAppRole = await detectAppRole(client);
    if (useAppRole) {
      await client.query('SET LOCAL ROLE hybrid_rag_app');
    }
    await client.query("SELECT set_config('app.auth_lookup', 'false', true)");
    await client.query("SELECT set_config('app.current_tenant_id', $1, true)", [ctx.tenantId]);
    await client.query("SELECT set_config('app.current_user_id', $1, true)", [ctx.userId ?? '']);
    return fn(client);
  });
}

/**
 * Executes pre-authentication lookups (register, login, refresh token validation)
 * under explicit auth_lookup scope.
 */
export async function withAuthLookupContext<T>(fn: (client: PoolClient) => Promise<T>): Promise<T> {
  return withTransaction(async (client) => {
    const useAppRole = await detectAppRole(client);
    if (useAppRole) {
      await client.query('SET LOCAL ROLE hybrid_rag_app');
    }
    await client.query("SELECT set_config('app.auth_lookup', 'true', true)");
    await client.query("SELECT set_config('app.current_tenant_id', '', true)");
    await client.query("SELECT set_config('app.current_user_id', '', true)");
    return fn(client);
  });
}
