-- Cache and once-a-day claim for next-step chips written for each app (backend/lib/tailoredNextSteps.js).
-- One row per project per UTC day, inserted BEFORE the model call, so there is at most one call per project per day.
-- Holds only the short suggestion words the model wrote (label, prompt): no person data. Rows older than 30 days can be deleted at will.
-- Additive and idempotent. Until it is applied the API makes no model call and shows the worker's fixed ideas, as before.
-- Rollback: backend/supabase/rollback/20261217000100_tailored_next_steps.down.sql
create table if not exists public.vibebuild_tailored_next_steps (
    project_id uuid not null references public.projects(id) on delete cascade,
    day        date not null,
    status     text not null default 'pending' check (status in ('pending', 'ready', 'failed', 'refused')),
    items      jsonb,
    created_at timestamptz not null default now(),
    updated_at timestamptz not null default now(),
    primary key (project_id, day)
);
create index if not exists vibebuild_tailored_next_steps_day_idx on public.vibebuild_tailored_next_steps (day);
-- Server side only (service role). No policies = no access for anon/authenticated.
alter table public.vibebuild_tailored_next_steps enable row level security;
revoke all on table public.vibebuild_tailored_next_steps from anon, authenticated;
