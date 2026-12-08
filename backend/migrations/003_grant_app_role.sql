-- Migration 003: Ensure current_user has SET permission on hybrid_rag_app (PostgreSQL 16+ / Supabase compatibility)
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'hybrid_rag_app') THEN
    EXECUTE format('GRANT hybrid_rag_app TO %I', current_user);
  END IF;
EXCEPTION WHEN insufficient_privilege OR undefined_object THEN
  RAISE NOTICE 'Skipping GRANT hybrid_rag_app due to insufficient privileges';
END $$;
