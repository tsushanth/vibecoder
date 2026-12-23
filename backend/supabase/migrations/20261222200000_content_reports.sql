-- Reports of AI-made content (Google Play AI-Generated Content policy: people can report or flag offensive output). Additive.
-- Written only by POST /api/reports (routes/reports.routes.js) with the service role, so the route's rate limits always apply.
-- RLS on with no policies and no grants: nobody reads or writes this table through the public API, signed in or not.
--
-- A report goes with the project it is about (ON DELETE CASCADE) and with the reporter's login when that is deleted (ON DELETE
-- CASCADE on auth.users), so account deletion leaves no report tied to the person without a change to vibebuild_purge_account_rows.
-- Rollback: supabase/rollback/20261222200000_content_reports.down.sql
set local lock_timeout = '5s';

create table if not exists public.vibebuild_content_reports (
    id bigint generated always as identity primary key,
    project_id uuid not null references public.projects(id) on delete cascade,
    reporter_id uuid references auth.users(id) on delete cascade,  -- null: reported without signing in
    reason text not null check (reason in ('offensive', 'sexual', 'violent', 'illegal', 'impersonation', 'other')),
    note text check (note is null or char_length(note) <= 1000),
    surface text not null default 'other' check (surface in ('preview', 'project', 'browse', 'browse_preview', 'web_preview', 'web_browse', 'other')),
    platform text not null default 'other' check (platform in ('android', 'ios', 'web', 'other')),
    status text not null default 'open' check (status in ('open', 'reviewed', 'removed', 'dismissed')),
    created_at timestamptz not null default now()
);
create index if not exists vibebuild_content_reports_project_idx on public.vibebuild_content_reports (project_id, created_at desc);
create index if not exists vibebuild_content_reports_open_idx on public.vibebuild_content_reports (created_at desc) where status = 'open';
-- One report per signed-in person and project (a second one is answered as already received).
create unique index if not exists vibebuild_content_reports_once on public.vibebuild_content_reports (project_id, reporter_id) where reporter_id is not null;

alter table public.vibebuild_content_reports enable row level security;
revoke all on public.vibebuild_content_reports from public, anon, authenticated;
