-- Retry queue for the private GitHub repos of deleted projects (backend/lib/repoDeletionQueue.js). A project or account delete queues
-- app-<projectId> before the rows go; a sweep on the API retries until the build server confirms the repo is gone, then removes the
-- entry. New table only, additive and idempotent. Access: service role only (RLS on, no policies, privileges removed from anon and
-- authenticated). Without this table the API logs "could not queue" and deletes behave exactly as before.
-- Rollback: backend/supabase/rollback/20261218000200_repo_deletion_queue.down.sql
create table if not exists public.vibebuild_repo_deletions (
    repo_name       text primary key check (repo_name ~ '^app-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'),
    project_id      text not null,
    attempts        integer not null default 0,
    queued_at       timestamptz not null default now(),
    last_attempt_at timestamptz,
    next_attempt_at timestamptz not null default now(),
    check (repo_name = 'app-' || project_id)
);
create index if not exists vibebuild_repo_deletions_due on public.vibebuild_repo_deletions (next_attempt_at);
alter table public.vibebuild_repo_deletions enable row level security;
revoke all on table public.vibebuild_repo_deletions from anon, authenticated;
