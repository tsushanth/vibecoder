-- What the build server's browser check of a new app came to (backend/lib/buildCheck.js): {browser: passed|failed|unavailable|not_run,
-- reason?, unresolved, at}. Written on the worker's ready callback, best effort; the API ignores a missing column. Additive and nullable.
-- Rollback: backend/supabase/rollback/20261218000100_projects_build_check.down.sql
alter table projects add column if not exists build_check jsonb;
