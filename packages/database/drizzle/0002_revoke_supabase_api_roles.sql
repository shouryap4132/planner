-- Supabase exposes the "public" schema through its auto-generated REST/GraphQL APIs as the
-- "anon" and "authenticated" roles, and by default grants those roles access to new tables.
-- This app never uses those APIs: all access goes through our own server. Remove the roles'
-- privileges on existing and future tables and sequences (RLS from 0001 is the second layer).
-- On plain PostgreSQL these roles do not exist and this migration does nothing.
DO $$
DECLARE
  r text;
BEGIN
  FOREACH r IN ARRAY ARRAY['anon', 'authenticated'] LOOP
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = r) THEN
      EXECUTE format('REVOKE ALL ON ALL TABLES IN SCHEMA public FROM %I', r);
      EXECUTE format('REVOKE ALL ON ALL SEQUENCES IN SCHEMA public FROM %I', r);
      EXECUTE format('ALTER DEFAULT PRIVILEGES IN SCHEMA public REVOKE ALL ON TABLES FROM %I', r);
      EXECUTE format('ALTER DEFAULT PRIVILEGES IN SCHEMA public REVOKE ALL ON SEQUENCES FROM %I', r);
    END IF;
  END LOOP;
END $$;
