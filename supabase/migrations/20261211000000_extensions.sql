-- =============================================================================
-- Platform extensions (Supabase-managed)
--
-- pg_cron  -> Supabase Cron: schedules outbox dispatch, lease reaping, worker
--             triggering and maintenance.
-- pg_net   -> outbound HTTP from the database, used only to wake the
--             Next.js worker route when ready jobs exist.
-- pgmq     -> Supabase Queues: durable job delivery with visibility timeouts.
-- supabase_vault -> stores the worker URL and shared secret used by pg_net.
--
-- NOTE: the PGlite test harness (tests/db/harness.ts) skips this file and loads
-- tests/db/shims/*.sql instead, because these extensions are not available in
-- WASM Postgres. Keep every other migration free of `create extension`.
-- =============================================================================

create extension if not exists pg_cron with schema pg_catalog;
create extension if not exists pg_net with schema extensions;
create extension if not exists pgmq;
create extension if not exists supabase_vault with schema vault;
