-- Migration 005: Store uploaded document binary payloads in PostgreSQL (Supabase DB storage backend)
CREATE TABLE IF NOT EXISTS document_blobs (
  storage_key TEXT PRIMARY KEY,
  tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  document_id UUID NOT NULL,
  content_type TEXT NOT NULL,
  byte_size BIGINT NOT NULL CHECK (byte_size > 0),
  data BYTEA NOT NULL,
  metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_document_blobs_tenant_doc
  ON document_blobs (tenant_id, document_id);

-- Automatically remove stored blob if parent document row is deleted
CREATE OR REPLACE FUNCTION delete_document_blob_on_document_delete()
RETURNS TRIGGER AS $$
BEGIN
  DELETE FROM document_blobs
  WHERE tenant_id = OLD.tenant_id
    AND (document_id = OLD.id OR storage_key = OLD.storage_key);
  RETURN OLD;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trg_documents_delete_blob ON documents;
CREATE TRIGGER trg_documents_delete_blob
  AFTER DELETE ON documents
  FOR EACH ROW
  EXECUTE FUNCTION delete_document_blob_on_document_delete();

ALTER TABLE document_blobs ENABLE ROW LEVEL SECURITY;
ALTER TABLE document_blobs FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS document_blobs_isolation_policy ON document_blobs;
CREATE POLICY document_blobs_isolation_policy ON document_blobs
  USING (tenant_id = current_app_tenant_id())
  WITH CHECK (tenant_id = current_app_tenant_id());

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'hybrid_rag_app') THEN
    GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE document_blobs TO hybrid_rag_app;
  END IF;
EXCEPTION WHEN insufficient_privilege OR undefined_object THEN
  RAISE NOTICE 'Skipping GRANT on document_blobs due to insufficient privileges';
END $$;
