import { describe, expect, it } from 'vitest';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

describe('Phase 2: Database Migrations & Schema Verification', () => {
  it('defines all required tables, pgvector HNSW index, and GIN FTS index in 001_initial_schema.sql', async () => {
    const sqlPath = path.resolve(__dirname, '../../migrations/001_initial_schema.sql');
    const sql = await readFile(sqlPath, 'utf8');

    for (const table of [
      'tenants',
      'users',
      'refresh_tokens',
      'user_course_permissions',
      'documents',
      'document_chunks',
      'conversations',
      'messages',
      'audit_logs',
    ]) {
      expect(sql).toContain(`CREATE TABLE IF NOT EXISTS ${table}`);
    }

    expect(sql).toContain('CREATE EXTENSION IF NOT EXISTS vector');
    expect(sql).toContain('vector(1536)');
    expect(sql).toContain('USING hnsw (embedding vector_cosine_ops)');
    expect(sql).toContain('USING gin (fts)');
  });

  it('enables FORCE ROW LEVEL SECURITY and transaction-scoped tenant policies in 002_rls_policies.sql', async () => {
    const rlsPath = path.resolve(__dirname, '../../migrations/002_rls_policies.sql');
    const sql = await readFile(rlsPath, 'utf8');

    for (const table of [
      'tenants',
      'users',
      'documents',
      'document_chunks',
      'conversations',
      'messages',
      'audit_logs',
    ]) {
      expect(sql).toContain(`ALTER TABLE ${table} ENABLE ROW LEVEL SECURITY`);
      expect(sql).toContain(`ALTER TABLE ${table} FORCE ROW LEVEL SECURITY`);
    }

    expect(sql).toContain("current_setting('app.current_tenant_id', true)");
    expect(sql).toContain("current_setting('app.current_user_id', true)");
  });
});
