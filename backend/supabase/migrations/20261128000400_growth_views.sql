-- Growth views: funnel, build success, activation and retention by country, locale and prompt language. EVERY view leaves out
-- internal accounts (users.is_internal), so none of them needs the email patterns the older queries use. Read-only, additive,
-- re-runnable (create or replace; a later change that drops or retypes a column needs `drop view` first, create or replace cannot).
-- Every view is `security_invoker`, so it runs with the caller's rights, and the browser roles have no grant on any of them. Needs 20261128000300_growth_signals.sql first, and PostgreSQL 15+ (this file stops with a message on older servers). Apply it only after the internal-account preview (backend/supabase/backfill/20261128_growth_internal_preview.sql) has been read and the backfill run. Run them as the service role / in the SQL editor.
-- Rollback: backend/supabase/rollback/20261128000400_growth_views.down.sql
-- Query examples and how to read each view: docs/growth/README.md
--
-- Definitions used throughout
--   real user          a users row with is_internal = false (Telegram tg_<id> accounts included)
--   built ready        the person has a project with status = 'ready'
--   ready in 24 h      a project created within 24 hours of signup that ended 'ready' (the ready time itself is not stored)
--   second day         projects created on two or more different UTC days
--   segment 'unknown'  the value was not captured (accounts and projects from before this migration, old clients, no edge header)
--   'no_project'       the person never created a project (so there is no prompt language at all)
--   prompt language    the language of the person's FIRST project's prompt (users) or of each project's prompt (projects)
--
-- DO NOT READ THESE VIEWS BEFORE THE BACKFILLS HAVE RUN (internal-account backfill, backend/scripts/backfill-prompt-lang.mjs): until
-- then internal accounts are still counted and every old project is 'unknown' by prompt language.

-- REQUIRES POSTGRESQL 15 OR NEWER: the views use `with (security_invoker = true)`, which older servers do not know. Check first, in the
-- SQL editor:  select version();   (or:  select current_setting('server_version_num')::int >= 150000;  must say true).
-- On an older server this file stops here with a plain message instead of a syntax error in the middle of the file, and nothing is created.
do $$
begin
    if current_setting('server_version_num')::int < 150000 then
        raise exception 'The vb_growth views need PostgreSQL 15 or newer (security_invoker views). This server is %. Run select version() to check, upgrade the project, then apply this migration again. Nothing was changed.', current_setting('server_version');
    end if;
end
$$;

create or replace view public.vb_growth_users with (security_invoker = true) as
select u.user_id,
       u.created_at,
       date_trunc('week', u.created_at at time zone 'utc')::date           as signup_week,
       coalesce(u.platform, 'unattributed')                                 as platform,
       u.locale,
       u.ui_language                                                        as ui_lang,
       nullif(split_part(u.locale, '-', 1), '')                             as locale_lang,
       substring(u.locale from '-([A-Z]{2})$')                              as locale_region,
       u.country
  from public.users u
 where not u.is_internal;

create or replace view public.vb_growth_projects with (security_invoker = true) as
select p.id,
       p.creator_id,
       p.created_at,
       p.status,
       p.source_channel,
       p.prompt_lang,
       p.prompt_script,
       p.locale,
       p.country
  from public.projects p
  join public.vb_growth_users u on u.user_id = p.creator_id;

-- One row per real person: what they did, with their segments attached.
create or replace view public.vb_growth_user_funnel with (security_invoker = true) as
with p as (
    select creator_id, created_at, status, prompt_lang, prompt_script,
           (created_at at time zone 'utc')::date as day,
           row_number() over (partition by creator_id order by created_at, id) as rn
      from public.projects
), agg as (
    select creator_id,
           count(*)                                           as projects,
           count(*) filter (where status = 'ready')           as ready_projects,
           count(distinct day)                                as project_days,
           min(created_at) filter (where status = 'ready')    as first_ready_project_at,
           max(prompt_lang)   filter (where rn = 1)           as first_prompt_lang,
           max(prompt_script) filter (where rn = 1)           as first_prompt_script
      from p group by creator_id
)
select u.user_id, u.signup_week, u.created_at as signed_up_at, u.platform, u.locale, u.ui_lang, u.locale_lang, u.locale_region, u.country,
       a.first_prompt_lang, a.first_prompt_script,
       coalesce(a.projects, 0)                                                              as projects,
       coalesce(a.projects, 0) >= 1                                                         as created_project,
       coalesce(a.ready_projects, 0) >= 1                                                   as built_ready,
       coalesce(a.first_ready_project_at <= u.created_at + interval '24 hours', false)      as built_ready_in_24h,
       coalesce(a.projects, 0) >= 2                                                         as second_project,
       coalesce(a.project_days, 0) >= 2                                                     as second_day
  from public.vb_growth_users u
  left join agg a on a.creator_id = u.user_id;

-- Funnel by segment: signups -> project -> ready build -> second project -> second day.
create or replace view public.vb_growth_funnel_by_segment with (security_invoker = true) as
select d.dimension, d.segment,
       count(*)                                              as signups,
       count(*) filter (where f.created_project)             as created_project,
       count(*) filter (where f.built_ready)                 as built_ready,
       count(*) filter (where f.built_ready_in_24h)          as built_ready_in_24h,
       count(*) filter (where f.second_project)              as second_project,
       count(*) filter (where f.second_day)                  as second_day,
       round(100.0 * count(*) filter (where f.built_ready) / nullif(count(*), 0), 1)        as built_ready_pct,
       round(100.0 * count(*) filter (where f.second_project) / nullif(count(*), 0), 1)     as second_project_pct
  from public.vb_growth_user_funnel f
 cross join lateral (values
        ('country',       coalesce(f.country, 'unknown')),
        ('locale',        coalesce(f.locale, 'unknown')),
        ('locale_lang',   coalesce(f.locale_lang, 'unknown')),
        ('locale_region', coalesce(f.locale_region, 'unknown')),
        ('ui_lang',       coalesce(f.ui_lang, 'unknown')),
        ('prompt_lang',   coalesce(f.first_prompt_lang, case when f.projects > 0 then 'unknown' else 'no_project' end)),
        ('prompt_script', coalesce(f.first_prompt_script, case when f.projects > 0 then 'unknown' else 'no_project' end)),
        ('platform',      f.platform)
 ) d(dimension, segment)
 group by d.dimension, d.segment;

-- Activation (first successful build) by language and country. A thin cut of the funnel for the "who activates" question.
create or replace view public.vb_growth_activation_by_lang with (security_invoker = true) as
select dimension, segment, signups, built_ready as activated, built_ready_in_24h as activated_in_24h,
       built_ready_pct as activated_pct,
       round(100.0 * built_ready_in_24h / nullif(signups, 0), 1) as activated_in_24h_pct
  from public.vb_growth_funnel_by_segment
 where dimension in ('locale_lang', 'ui_lang', 'prompt_lang', 'prompt_script', 'country');

-- Build success by prompt language: every project that finished (ready or failed); builds still running are not counted.
create or replace view public.vb_growth_build_success_by_prompt_lang with (security_invoker = true) as
select coalesce(prompt_lang, 'unknown')   as prompt_lang,
       coalesce(prompt_script, 'unknown') as prompt_script,
       count(*) filter (where status = 'ready')                                      as ready,
       count(*) filter (where status = 'failed')                                     as failed,
       round(100.0 * count(*) filter (where status = 'ready') / nullif(count(*), 0), 1) as success_pct,
       count(*) filter (where status = 'ready'  and created_at > now() - interval '28 days') as ready_28d,
       count(*) filter (where status = 'failed' and created_at > now() - interval '28 days') as failed_28d,
       round(100.0 * count(*) filter (where status = 'ready' and created_at > now() - interval '28 days')
             / nullif(count(*) filter (where created_at > now() - interval '28 days'), 0), 1) as success_pct_28d
  from public.vb_growth_projects
 where status in ('ready', 'failed')
 group by 1, 2;

-- Retention by signup week and language. Activity on a day = any project created that day, or any app_open / login / build /
-- change / publish event. Project days exist for all history, events only since 2026-11-10 (app_open since 2026-11-26), so
-- older cohorts are a lower bound. N is counted from the signup day (UTC): dN_exact = active exactly on day N, dN_plus = active
-- on day N or later. A cohort row only counts people old enough to have had day N (dN_eligible).
create or replace view public.vb_growth_retention_cohorts with (security_invoker = true) as
with act as (
    select user_id, (created_at at time zone 'utc')::date as day
      from public.app_events
     where user_id is not null and event in ('app_open', 'login', 'build_started', 'tweak_started', 'publish')
    union
    select creator_id, (created_at at time zone 'utc')::date from public.projects
), today as (select (now() at time zone 'utc')::date as d),
per as (
    select f.user_id, f.signup_week, f.locale_lang, f.first_prompt_lang, f.projects,
           (f.signed_up_at at time zone 'utc')::date as d0,
           n.n,
           exists (select 1 from act a where a.user_id = f.user_id and a.day = (f.signed_up_at at time zone 'utc')::date + n.n) as exact,
           exists (select 1 from act a where a.user_id = f.user_id and a.day >= (f.signed_up_at at time zone 'utc')::date + n.n) as plus
      from public.vb_growth_user_funnel f
     cross join (values (1), (7), (30)) n(n)
)
select p.signup_week, b.basis, b.lang,
       count(distinct p.user_id)                                                          as cohort_size,
       count(*) filter (where p.n = 1  and p.d0 + 1  < t.d)                               as d1_eligible,
       count(*) filter (where p.n = 1  and p.d0 + 1  < t.d and p.exact)                   as d1_exact,
       count(*) filter (where p.n = 1  and p.d0 + 1  < t.d and p.plus)                    as d1_plus,
       count(*) filter (where p.n = 7  and p.d0 + 7  < t.d)                               as d7_eligible,
       count(*) filter (where p.n = 7  and p.d0 + 7  < t.d and p.exact)                   as d7_exact,
       count(*) filter (where p.n = 7  and p.d0 + 7  < t.d and p.plus)                    as d7_plus,
       count(*) filter (where p.n = 30 and p.d0 + 30 < t.d)                               as d30_eligible,
       count(*) filter (where p.n = 30 and p.d0 + 30 < t.d and p.exact)                   as d30_exact,
       count(*) filter (where p.n = 30 and p.d0 + 30 < t.d and p.plus)                    as d30_plus
  from per p
 cross join today t
 cross join lateral (values ('all', 'all'), ('locale_lang', coalesce(p.locale_lang, 'unknown')),
        ('prompt_lang', coalesce(p.first_prompt_lang, case when p.projects > 0 then 'unknown' else 'no_project' end))) b(basis, lang)
 group by p.signup_week, b.basis, b.lang;
-- count(distinct p.user_id) counts each person once even though `per` holds three rows (N = 1, 7, 30) for them.

-- Server-side only, like the tables: views run with their owner's rights, so keep the browser roles out.
revoke all on public.vb_growth_users, public.vb_growth_projects, public.vb_growth_user_funnel, public.vb_growth_funnel_by_segment,
              public.vb_growth_activation_by_lang, public.vb_growth_build_success_by_prompt_lang, public.vb_growth_retention_cohorts
    from public, anon, authenticated;
