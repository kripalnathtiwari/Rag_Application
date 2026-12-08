-- Migration 004: Grant USAGE on extensions schema (Supabase pgvector compatibility for hybrid_rag_app)
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'hybrid_rag_app')
     AND EXISTS (SELECT 1 FROM pg_namespace WHERE nspname = 'extensions') THEN
    GRANT USAGE ON SCHEMA extensions TO hybrid_rag_app;
    GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA extensions TO hybrid_rag_app;
  END IF;
EXCEPTION WHEN insufficient_privilege OR undefined_object THEN
  RAISE NOTICE 'Skipping GRANT USAGE ON SCHEMA extensions due to insufficient privileges';
END $$;
