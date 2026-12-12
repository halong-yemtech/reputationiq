-- =============================================================================
-- Trigram matching for substring search over large tables.
--
-- pg_trgm is provided by Supabase. It lives in its own *_extensions.sql file
-- because the PGlite test harness loads the extension itself and skips files
-- with this suffix (tests/db/harness.ts).
-- =============================================================================

create extension if not exists pg_trgm with schema extensions;
