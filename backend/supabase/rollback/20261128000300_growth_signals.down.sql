-- Reverses 20261128000300_growth_signals.sql (run 20261128000400_growth_views.down.sql first: the views read these columns).
-- The API can stay as it is: it fails soft without these objects. Dropping the columns loses locale, UI language, country, the
-- internal flag and the prompt language of every row. COPY THE ALLOWLIST TABLE FIRST if you will want it again:
--   create table public.vibebuild_internal_accounts_copy as select * from public.vibebuild_internal_accounts;
-- (the copy is not dropped here). The deleted duplicate milestone rows (if any) are not restored.
drop index if exists public.app_events_milestone_once;
drop table if exists public.vibebuild_internal_accounts;
drop index if exists public.users_is_internal_idx;
drop index if exists public.projects_prompt_lang_created_idx;
alter table public.projects
    drop column if exists growth_origin,
    drop column if exists prompt_script,
    drop column if exists prompt_lang,
    drop column if exists country,
    drop column if exists locale;
alter table public.users
    drop column if exists is_internal,
    drop column if exists country,
    drop column if exists ui_language,
    drop column if exists locale;
-- The events keep their growth props (they are plain json); remove them and the milestone events with:
--   update public.app_events set props = props - 'locale' - 'country' - 'prompt_lang' - 'prompt_script' - 'internal' - 'ui_lang';
--   delete from public.app_events where event in ('first_project', 'second_project', 'first_build_success');
