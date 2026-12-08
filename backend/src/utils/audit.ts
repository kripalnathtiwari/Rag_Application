import type { PoolClient } from 'pg';
import { getPool } from '../database/pool.js';

export interface AuditLogInput {
  tenantId: string | null;
  userId: string | null;
  action: string;
  resourceType: string;
  resourceId?: string | null;
  ipAddress?: string | null;
  metadata?: Record<string, unknown>;
}

export async function recordAuditLog(input: AuditLogInput, client?: PoolClient): Promise<void> {
  const executor = client ?? getPool();
  await executor.query(
    `INSERT INTO audit_logs (tenant_id, user_id, action, resource_type, resource_id, ip_address, metadata)
     VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb)`,
    [
      input.tenantId,
      input.userId,
      input.action,
      input.resourceType,
      input.resourceId ?? null,
      input.ipAddress ?? null,
      JSON.stringify(input.metadata ?? {}),
    ],
  );
}
