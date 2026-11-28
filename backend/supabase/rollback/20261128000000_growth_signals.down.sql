-- Reverses 20261128000000_growth_signals.sql (and needs 20261128000100_growth_views.down.sql run first: the views read these columns).
-- Roll the API back first or leave it: it fails soft without these objects. Dropping the columns loses locale, country,
-- the internal flag and the prompt language of every row.
drop index if exists public.app_events_milestone_once;
drop table if exists public.vibebuild_internal_accounts;
drop index if exists public.users_is_internal_idx;
drop index if exists public.projects_prompt_lang_created_idx;
alter table public.projects
    drop column if exists prompt_script,
    drop column if exists prompt_lang,
    drop column if exists country,
    drop column if exists locale;
alter table public.users
    drop column if exists is_internal,
    drop column if exists country,
    drop column if exists locale;
-- The events keep their locale/country/prompt_lang/internal props (they are plain json); delete them with:
--   update public.app_events set props = props - 'locale' - 'country' - 'prompt_lang' - 'prompt_script' - 'internal';
--   delete from public.app_events where event in ('first_project', 'second_project', 'first_build_success');
