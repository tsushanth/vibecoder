-- Slack and Google Chat apps (lib/chatapps). Additive and idempotent; the apps work from memory while these tables are missing.
-- Ids only: no message text, prompt or name is stored. The Replitor project is shared with SimplyApply: only new tables here.
-- Rollback: drop table if exists public.chat_identities, public.chat_app_threads, public.chat_app_active;

-- 1. A chat identity linked to a VibeBuild account with a one-time code (kept apart from users.telegram_id, which Telegram and
--    the SMS/WhatsApp bot share, so one account can be linked from Telegram and Slack at the same time).
create table if not exists public.chat_identities (
    channel      text not null,                 -- slack | gchat
    external_id  text not null,                 -- slack: <team_id>:<user_id>; gchat: users/<id>
    user_id      text not null,                 -- users.user_id
    created_at   timestamptz not null default now(),
    updated_at   timestamptz not null default now(),
    primary key (channel, external_id)
);
create index if not exists chat_identities_user_idx on public.chat_identities (user_id);

-- 2. Which app a thread belongs to, per person: the builder's own app, and each remixer's private copy. "change X" in that thread
--    changes the speaker's app. Dropped after 180 days.
create table if not exists public.chat_app_threads (
    channel      text not null,
    thread_key   text not null,                 -- slack: <team>:<channel>:<thread_ts>; gchat: spaces/x/threads/y or dm:spaces/x
    actor_key    text not null,                 -- the chat identity (as in chat_identities.external_id)
    project_id   uuid not null,
    created_at   timestamptz not null default now(),
    updated_at   timestamptz not null default now(),
    primary key (channel, thread_key, actor_key)
);
create index if not exists chat_app_threads_updated_idx on public.chat_app_threads (updated_at);

-- 3. The build each identity is waiting for, so a deploy or restart can still post its card. Deleted when the build ends.
create table if not exists public.chat_app_active (
    channel      text not null,
    actor_key    text not null,
    project_id   uuid not null,
    conv         jsonb not null,                -- where to post: channel/space and thread ids
    status_ref   jsonb not null,                -- the status message to edit
    language     text,
    user_id      text,
    started_at   timestamptz not null default now(),
    primary key (channel, actor_key)
);

alter table public.chat_identities  enable row level security;
alter table public.chat_app_threads enable row level security;
alter table public.chat_app_active  enable row level security;
revoke all on table public.chat_identities, public.chat_app_threads, public.chat_app_active from anon, authenticated;
