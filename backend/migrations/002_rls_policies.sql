-- Migration 002: Row-Level Security (RLS) policies and helper functions

-- Helper function reading transaction-scoped tenant UUID safely
CREATE OR REPLACE FUNCTION current_app_tenant_id()
RETURNS UUID AS $$
BEGIN
  RETURN NULLIF(current_setting('app.current_tenant_id', true), '')::uuid;
EXCEPTION WHEN invalid_text_representation THEN
  RETURN NULL;
END;
$$ LANGUAGE plpgsql STABLE;

CREATE OR REPLACE FUNCTION current_app_user_id()
RETURNS UUID AS $$
BEGIN
  RETURN NULLIF(current_setting('app.current_user_id', true), '')::uuid;
EXCEPTION WHEN invalid_text_representation THEN
  RETURN NULL;
END;
$$ LANGUAGE plpgsql STABLE;

CREATE OR REPLACE FUNCTION current_app_auth_lookup()
RETURNS BOOLEAN AS $$
BEGIN
  RETURN COALESCE(current_setting('app.auth_lookup', true), 'false') = 'true';
END;
$$ LANGUAGE plpgsql STABLE;

-- Enable & force RLS on tenant-scoped data tables
ALTER TABLE tenants ENABLE ROW LEVEL SECURITY;
ALTER TABLE tenants FORCE ROW LEVEL SECURITY;

ALTER TABLE users ENABLE ROW LEVEL SECURITY;
ALTER TABLE users FORCE ROW LEVEL SECURITY;

ALTER TABLE refresh_tokens ENABLE ROW LEVEL SECURITY;
ALTER TABLE refresh_tokens FORCE ROW LEVEL SECURITY;

ALTER TABLE user_course_permissions ENABLE ROW LEVEL SECURITY;
ALTER TABLE user_course_permissions FORCE ROW LEVEL SECURITY;

ALTER TABLE documents ENABLE ROW LEVEL SECURITY;
ALTER TABLE documents FORCE ROW LEVEL SECURITY;

ALTER TABLE document_chunks ENABLE ROW LEVEL SECURITY;
ALTER TABLE document_chunks FORCE ROW LEVEL SECURITY;

ALTER TABLE conversations ENABLE ROW LEVEL SECURITY;
ALTER TABLE conversations FORCE ROW LEVEL SECURITY;

ALTER TABLE messages ENABLE ROW LEVEL SECURITY;
ALTER TABLE messages FORCE ROW LEVEL SECURITY;

ALTER TABLE audit_logs ENABLE ROW LEVEL SECURITY;
ALTER TABLE audit_logs FORCE ROW LEVEL SECURITY;

-- Tenants policies
DROP POLICY IF EXISTS tenants_isolation_policy ON tenants;
CREATE POLICY tenants_isolation_policy ON tenants
  USING (current_app_auth_lookup() OR id = current_app_tenant_id())
  WITH CHECK (current_app_auth_lookup() OR id = current_app_tenant_id());

-- Users policies
DROP POLICY IF EXISTS users_isolation_policy ON users;
CREATE POLICY users_isolation_policy ON users
  USING (current_app_auth_lookup() OR tenant_id = current_app_tenant_id())
  WITH CHECK (current_app_auth_lookup() OR tenant_id = current_app_tenant_id());

-- Refresh tokens policies
DROP POLICY IF EXISTS refresh_tokens_isolation_policy ON refresh_tokens;
CREATE POLICY refresh_tokens_isolation_policy ON refresh_tokens
  USING (current_app_auth_lookup() OR tenant_id = current_app_tenant_id())
  WITH CHECK (current_app_auth_lookup() OR tenant_id = current_app_tenant_id());

-- User course permissions policies
DROP POLICY IF EXISTS user_course_permissions_isolation_policy ON user_course_permissions;
CREATE POLICY user_course_permissions_isolation_policy ON user_course_permissions
  USING (tenant_id = current_app_tenant_id())
  WITH CHECK (tenant_id = current_app_tenant_id());

-- Documents policies
DROP POLICY IF EXISTS documents_isolation_policy ON documents;
CREATE POLICY documents_isolation_policy ON documents
  USING (tenant_id = current_app_tenant_id())
  WITH CHECK (tenant_id = current_app_tenant_id());

-- Document chunks policies
DROP POLICY IF EXISTS document_chunks_isolation_policy ON document_chunks;
CREATE POLICY document_chunks_isolation_policy ON document_chunks
  USING (tenant_id = current_app_tenant_id())
  WITH CHECK (tenant_id = current_app_tenant_id());

-- Conversations policies (enforces both tenant_id AND user_id ownership)
DROP POLICY IF EXISTS conversations_isolation_policy ON conversations;
CREATE POLICY conversations_isolation_policy ON conversations
  USING (
    tenant_id = current_app_tenant_id()
    AND (current_app_user_id() IS NULL OR user_id = current_app_user_id())
  )
  WITH CHECK (
    tenant_id = current_app_tenant_id()
    AND (current_app_user_id() IS NULL OR user_id = current_app_user_id())
  );

-- Messages policies (enforces tenant_id AND conversation ownership)
DROP POLICY IF EXISTS messages_isolation_policy ON messages;
CREATE POLICY messages_isolation_policy ON messages
  USING (
    tenant_id = current_app_tenant_id()
    AND (
      current_app_user_id() IS NULL
      OR EXISTS (
        SELECT 1 FROM conversations c
        WHERE c.id = messages.conversation_id
          AND c.tenant_id = current_app_tenant_id()
          AND c.user_id = current_app_user_id()
      )
    )
  )
  WITH CHECK (
    tenant_id = current_app_tenant_id()
    AND (
      current_app_user_id() IS NULL
      OR EXISTS (
        SELECT 1 FROM conversations c
        WHERE c.id = messages.conversation_id
          AND c.tenant_id = current_app_tenant_id()
          AND c.user_id = current_app_user_id()
      )
    )
  );

-- Audit logs policies
DROP POLICY IF EXISTS audit_logs_isolation_policy ON audit_logs;
CREATE POLICY audit_logs_isolation_policy ON audit_logs
  USING (current_app_auth_lookup() OR tenant_id = current_app_tenant_id())
  WITH CHECK (current_app_auth_lookup() OR tenant_id = current_app_tenant_id());

-- Create a non-superuser role for RLS verification & least-privilege execution where supported
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'hybrid_rag_app') THEN
    CREATE ROLE hybrid_rag_app NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT;
  END IF;
  GRANT USAGE ON SCHEMA public TO hybrid_rag_app;
  GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO hybrid_rag_app;
  GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO hybrid_rag_app;
  ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO hybrid_rag_app;
  ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT USAGE, SELECT ON SEQUENCES TO hybrid_rag_app;
EXCEPTION WHEN insufficient_privilege THEN
  RAISE NOTICE 'Skipping hybrid_rag_app role creation due to insufficient privileges';
END $$;
