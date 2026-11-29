-- Index for per-project questions on usage events (the funnel query in docs/analytics.md joins on props->>'project_id').
-- Partial, so rows without a project id add nothing. app_events is small today; on a large table run the same statement by hand
-- with CREATE INDEX CONCURRENTLY outside a transaction. NOT applied by this change.
create index if not exists app_events_project_id on public.app_events ((props ->> 'project_id')) where props ? 'project_id';
