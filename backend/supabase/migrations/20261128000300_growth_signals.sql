-- Growth signals: where people come from (device locale, coarse country), what language they write their prompts in, and which
-- accounts are ours. Additive and idempotent; no table rewrite (every new column is nullable or a constant default), no backfill here.
-- Needs public.app_events (20261110000000_app_events.sql). Numbered after 20261128000200_vibebuild_spend_budget.sql (the cost guard's
-- budget tables): the two share no objects and apply in either order, the numbers only fix the order the files run in.
-- The Replitor project is shared with SimplyApply: only VibeBuild tables are touched.
-- Rollback: backend/supabase/rollback/20261128000300_growth_signals.down.sql
--
-- ORDER: APPLY THIS MIGRATION BEFORE DEPLOYING THE BACKEND. The API tolerates the growth COLUMNS and the allowlist table being
-- missing (it skips those writes and retries every minute), but not the unique index at the bottom: a backend that is live first can
-- write a second first_project row for a person (they delete their projects and create a new one), and creating the index then
-- fails on the duplicate. The statement below this header therefore removes duplicates first, so the migration still applies, but
-- applying it first is the clean path.
--
-- What is stored (nothing else; see docs/analytics.md "Growth signals"):
--   users.locale          BCP-47 tag the app/browser reported, e.g. pt-BR. First value seen; never overwritten.
--   users.ui_language     the language the app was showing (the in-app picker), same shape as locale. First value seen.
--   users.country         two-letter ISO code from our edge proxy's header (only behind its shared secret). Never an IP, region or city.
--   users.is_internal     our own / test account (owner, staff, test labs). Set from the allowlist below, never cleared by code.
--   projects.locale / country   copied from the request that created the project (else from the user row)
--   projects.prompt_lang  ISO 639-1 language of the prompt; 'und' when unknown; 'hi-Latn' (Hindi/Urdu typed in Latin letters),
--                         'bn-Latn', 'und-Latn' for South Asian languages in Latin letters. Detected locally; the prompt text is not copied.
--   projects.prompt_script  latin | cyrillic | arabic | devanagari | cjk | ... (lib/promptLanguage.js PROMPT_SCRIPTS)
--   projects.growth_origin  generate | save | fork: where the row came from. Only generated projects that built ready count toward
--                         first_project / second_project / first_build_success; forks and saved bundles do not. Null on older rows,
--                         which count as generated.
-- Whether a build succeeded is projects.status ('ready' / 'failed'), which already exists.

alter table public.users
    add column if not exists locale      text    check (locale ~ '^[a-z]{2,3}(-[A-Z][a-z]{3})?(-([A-Z]{2}|[0-9]{3}))?$'),
    add column if not exists ui_language text    check (ui_language ~ '^[a-z]{2,3}(-[A-Z][a-z]{3})?(-([A-Z]{2}|[0-9]{3}))?$'),
    add column if not exists country     text    check (country ~ '^[A-Z]{2}$'),
    add column if not exists is_internal boolean not null default false;

alter table public.projects
    add column if not exists locale        text check (locale ~ '^[a-z]{2,3}(-[A-Z][a-z]{3})?(-([A-Z]{2}|[0-9]{3}))?$'),
    add column if not exists country       text check (country ~ '^[A-Z]{2}$'),
    add column if not exists prompt_lang   text check (prompt_lang ~ '^(([a-z]{2,3}|und)(-Latn)?)$'),
    add column if not exists prompt_script text,
    add column if not exists growth_origin text check (growth_origin in ('generate', 'save', 'fork'));

create index if not exists projects_prompt_lang_created_idx on public.projects (prompt_lang, created_at desc);
create index if not exists users_is_internal_idx on public.users (user_id) where is_internal;

-- Who is internal. The API reads this (every 5 minutes) and the backfill file reads it. Kinds:
--   user_id         exact user id (also Telegram's tg_<id> accounts)
--   email           exact address (compared in lower case)
--   email_domain    the part after the @ (a leading @ is ignored)
--   email_contains  a substring of the address; at least 6 characters, because a short value flags real people
--                   ("test" matches latest.news@...). Prefer the exact kinds.
-- Fill it from a private copy of backend/supabase/backfill/internal_allowlist.example.sql; do not commit real addresses.
create table if not exists public.vibebuild_internal_accounts (
    id         uuid primary key default gen_random_uuid(),
    kind       text not null check (kind in ('user_id', 'email', 'email_domain', 'email_contains')),
    value      text not null check (length(value) between 1 and 255),
    note       text,
    created_at timestamptz not null default now(),
    unique (kind, value),
    check (kind <> 'email_contains' or length(trim(both '@' from value)) >= 6)
);
alter table public.vibebuild_internal_accounts enable row level security;
revoke all on table public.vibebuild_internal_accounts from anon, authenticated;

-- first_project, second_project and first_build_success happen once per person: a second insert fails and the API treats that as
-- "already recorded". Duplicates written before this index existed (the backend deployed first) are removed first, keeping the
-- earliest row of each (person, event); it touches only these three event names.
do $$
declare dupes bigint;
begin
    select count(*) into dupes
      from public.app_events e
      join public.app_events k on k.event = e.event and k.user_id = e.user_id and (k.created_at, k.id) < (e.created_at, e.id)
     where e.event in ('first_project', 'second_project', 'first_build_success');
    raise notice 'growth_signals: removing % duplicate milestone row(s) (first_project / second_project / first_build_success only)', dupes;
end $$;

delete from public.app_events e
 using public.app_events k
 where e.event in ('first_project', 'second_project', 'first_build_success')
   and k.event = e.event
   and k.user_id = e.user_id
   and (k.created_at, k.id) < (e.created_at, e.id);

create unique index if not exists app_events_milestone_once
    on public.app_events (user_id, event)
    where event in ('first_project', 'second_project', 'first_build_success');
