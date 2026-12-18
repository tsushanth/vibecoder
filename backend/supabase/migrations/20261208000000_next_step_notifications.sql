-- Notifications that suggest next steps for an existing project, and the switches that turn them off.
-- Additive and idempotent. NOT applied to production by this file being in the repo: apply it by hand BEFORE turning the sender on
-- (docs/next-steps-notifications.md). The API works without it: with the columns missing every toggle reads "on" and the in-app ideas
-- behave as before; the sender refuses to send.
-- Rollback: backend/supabase/rollback/20261208000000_next_step_notifications.down.sql

-- Account level: off stops every suggestion notification and hides the ideas in the app. Default on.
alter table users add column if not exists suggestion_notifications_enabled boolean not null default true;
-- Project level: off stops notifications for this project and hides its ideas in the app. Default on.
alter table projects add column if not exists suggestions_enabled boolean not null default true;

-- One row per notification the sender decided to send. Written BEFORE the send (status 'pending'), then 'sent' or 'failed'.
-- Ids and closed idea ids only: no email address, no device token, no project text, no notification words.
create table if not exists next_step_notifications (
    id             uuid primary key default gen_random_uuid(),
    user_id        text not null,
    project_id     uuid not null references projects(id) on delete cascade, -- a deleted project or account removes its rows
    idea_ids       text[] not null default '{}',                               -- closed idea ids from worker/lib/nextsteps.js
    channel        text not null check (channel in ('push', 'email')),
    status         text not null default 'pending' check (status in ('pending', 'sent', 'failed')),
    dedupe_key     text not null,                                             -- ns1:<project id>:<UTC day>: one attempt per project per day
    ignored_streak integer not null default 0,                                -- notifications in a row for this project that nobody opened, before this one
    created_at     timestamptz not null default now(),
    sent_at        timestamptz,
    opened_at      timestamptz,                                               -- first tap on the push or the email button
    constraint next_step_notifications_ideas_len check (cardinality(idea_ids) <= 3)
);
-- A failed attempt does not hold its key, so a later run may try again; a pending or sent one does.
create unique index if not exists next_step_notifications_dedupe_idx on next_step_notifications (dedupe_key) where status <> 'failed';
create index if not exists next_step_notifications_user_created_idx on next_step_notifications (user_id, created_at desc);
create index if not exists next_step_notifications_project_created_idx on next_step_notifications (project_id, created_at desc);

-- Server side only (the API uses the service role). No policies = no access for anon/authenticated.
alter table next_step_notifications enable row level security;
revoke all on table next_step_notifications from anon, authenticated;
