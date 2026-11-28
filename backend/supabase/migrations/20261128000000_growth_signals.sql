-- Growth signals: where people come from (device locale, coarse country), what language they write their prompts in, and which
-- accounts are ours. Additive and idempotent; no table rewrite (every new column is nullable or a constant default), no backfill here.
-- The API works with or without it: every write that needs these objects is best effort, skips quietly while they are missing and
-- retries after a minute, so the migration and the code deploy can go in either order.
-- The Replitor project is shared with SimplyApply: only VibeBuild tables are touched.
-- Rollback: backend/supabase/rollback/20261128000000_growth_signals.down.sql
--
-- What is stored (nothing else; see docs/analytics.md "Growth signals"):
--   users.locale          BCP-47 tag the app/browser reported, e.g. pt-BR. First value seen; never overwritten.
--   users.country         two-letter code from the edge proxy's country header. Never an IP address, never a region or city.
--   users.is_internal     our own / test account (owner, staff, test labs). Set from the allowlist below, never cleared by code.
--   projects.locale / country   copied from the request that created the project (else from the user row)
--   projects.prompt_lang  ISO 639-1 language of the prompt, 'und' when unknown. Detected locally; the prompt text is not copied.
--   projects.prompt_script  latin | cyrillic | arabic | devanagari | cjk | ... (lib/promptLanguage.js PROMPT_SCRIPTS)
-- Whether a build succeeded is projects.status ('ready' / 'failed'), which already exists.

alter table public.users
    add column if not exists locale      text    check (locale ~ '^[a-z]{2,3}(-[A-Z][a-z]{3})?(-([A-Z]{2}|[0-9]{3}))?$'),
    add column if not exists country     text    check (country ~ '^[A-Z]{2}$'),
    add column if not exists is_internal boolean not null default false;

alter table public.projects
    add column if not exists locale        text check (locale ~ '^[a-z]{2,3}(-[A-Z][a-z]{3})?(-([A-Z]{2}|[0-9]{3}))?$'),
    add column if not exists country       text check (country ~ '^[A-Z]{2}$'),
    add column if not exists prompt_lang   text check (prompt_lang ~ '^([a-z]{2,3}|und)$'),
    add column if not exists prompt_script text;

create index if not exists projects_prompt_lang_created_idx on public.projects (prompt_lang, created_at desc);
create index if not exists users_is_internal_idx on public.users (user_id) where is_internal;

-- Who is internal. The API reads this (every 5 minutes) and the backfill file reads it. Kinds:
--   user_id         exact user id (also Telegram's tg_<id> accounts)
--   email           exact address (compared in lower case)
--   email_domain    the part after the @
--   email_contains  a substring of the address (test-lab accounts, "+test" aliases)
-- Fill it from a private copy of backend/supabase/backfill/internal_allowlist.example.sql; do not commit real addresses.
create table if not exists public.vibebuild_internal_accounts (
    id         uuid primary key default gen_random_uuid(),
    kind       text not null check (kind in ('user_id', 'email', 'email_domain', 'email_contains')),
    value      text not null check (length(value) between 1 and 255),
    note       text,
    created_at timestamptz not null default now(),
    unique (kind, value)
);
alter table public.vibebuild_internal_accounts enable row level security;
revoke all on table public.vibebuild_internal_accounts from anon, authenticated;

-- first_project, second_project and first_build_success happen once per person: a second insert fails and the API treats that as "already recorded".
create unique index if not exists app_events_milestone_once
    on public.app_events (user_id, event)
    where event in ('first_project', 'second_project', 'first_build_success');
