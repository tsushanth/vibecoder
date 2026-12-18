-- Visitor analytics inside published apps: page views, unique and returning visitors, and named events, per app per UTC day.
-- Additive and idempotent. The Replitor project is shared with SimplyApply: every object here is VibeBuild-specific.
-- Rollback: backend/supabase/rollback/20261216000000_app_visitor_analytics.down.sql
--
-- Privacy: no address, user agent, page address or personal data is stored. A visitor is a random id made in their browser
-- (localStorage on the app's own address). The database keeps only sha256(project id + ':' + that id), so the same browser has
-- unrelated hashes in different apps, and the raw id never reaches a table. A visitor hash is deleted 90 days after its last visit.
-- Event rows hold a short name chosen by the app (letters, digits, _ and -) and a count: no properties.

create table if not exists public.vibebuild_app_traffic_daily (
    project_id uuid    not null references public.projects(id) on delete cascade,
    day        date    not null,
    pageviews  integer not null default 0 check (pageviews >= 0),
    visitors   integer not null default 0 check (visitors >= 0),   -- distinct visitor hashes seen this day
    returning_visitors integer not null default 0 check (returning_visitors >= 0),  -- of those, seen on an earlier day too
    primary key (project_id, day)
);

create table if not exists public.vibebuild_app_visitors (
    project_id   uuid not null references public.projects(id) on delete cascade,
    visitor_hash text not null check (visitor_hash ~ '^[0-9a-f]{32}$'),
    first_day    date not null,
    last_day     date not null,
    primary key (project_id, visitor_hash)
);
create index if not exists vibebuild_app_visitors_last_day on public.vibebuild_app_visitors (last_day);

create table if not exists public.vibebuild_app_event_daily (
    project_id uuid    not null references public.projects(id) on delete cascade,
    day        date    not null,
    event      text    not null check (event ~ '^[a-z0-9_-]{1,40}$'),
    count      integer not null default 0 check (count >= 0),
    primary key (project_id, day, event)
);

-- Server-side only (service role bypasses RLS). No policies = no access for anon/authenticated.
alter table public.vibebuild_app_traffic_daily enable row level security;
alter table public.vibebuild_app_visitors enable row level security;
alter table public.vibebuild_app_event_daily enable row level security;
revoke all on table public.vibebuild_app_traffic_daily from anon, authenticated;
revoke all on table public.vibebuild_app_visitors from anon, authenticated;
revoke all on table public.vibebuild_app_event_daily from anon, authenticated;

-- One page view of the published app at this subdomain, from the visitor id p_vid (32 hex characters made in the browser, or null
-- for pages cached before the id existed). False when no active deployment has that name.
create or replace function public.vibebuild_record_app_view(p_subdomain text, p_vid text)
returns boolean
language plpgsql
set search_path = public, pg_temp
as $$
declare
    v_project uuid;
    v_today   date := (now() at time zone 'utc')::date;
    v_hash    text;
    v_first   date;
    v_new     boolean;
    v_vis     integer := 0;
    v_ret     integer := 0;
begin
    select d.project_id into v_project
      from public.deployments d
     where d.subdomain = p_subdomain and d.status = 'active' and d.project_id is not null
     order by d.deployed_at desc nulls last
     limit 1;
    if v_project is null then return false; end if;

    if p_vid ~ '^[0-9a-f]{32}$' then
        v_hash := left(encode(sha256(convert_to(v_project::text || ':' || p_vid, 'UTF8')), 'hex'), 32);
        insert into public.vibebuild_app_visitors as x (project_id, visitor_hash, first_day, last_day)
        values (v_project, v_hash, v_today, v_today)
        on conflict (project_id, visitor_hash) do update set last_day = excluded.last_day
         where x.last_day < excluded.last_day
        returning x.first_day, (xmax = 0) into v_first, v_new;
        if found then
            v_vis := 1;                                   -- first view today by this visitor
            if not v_new and v_first < v_today then v_ret := 1; end if;
        end if;
    end if;

    insert into public.vibebuild_app_traffic_daily as t (project_id, day, pageviews, visitors, returning_visitors)
    values (v_project, v_today, 1, v_vis, v_ret)
    on conflict (project_id, day) do update
       set pageviews = t.pageviews + 1, visitors = t.visitors + v_vis, returning_visitors = t.returning_visitors + v_ret;

    -- About once in 500 views: forget visitor hashes not seen for 90 days (bounded, so no single view pays much).
    if random() < 0.002 then
        delete from public.vibebuild_app_visitors
         where ctid in (select ctid from public.vibebuild_app_visitors where last_day < v_today - 90 limit 5000);
    end if;
    return true;
end;
$$;

-- One named event from the published app. At most 50 different names per app per day: a new name past that is dropped (false).
create or replace function public.vibebuild_record_app_event(p_subdomain text, p_event text)
returns boolean
language plpgsql
set search_path = public, pg_temp
as $$
declare
    v_project uuid;
    v_today   date := (now() at time zone 'utc')::date;
begin
    if p_event is null or p_event !~ '^[a-z0-9_-]{1,40}$' then return false; end if;
    select d.project_id into v_project
      from public.deployments d
     where d.subdomain = p_subdomain and d.status = 'active' and d.project_id is not null
     order by d.deployed_at desc nulls last
     limit 1;
    if v_project is null then return false; end if;

    update public.vibebuild_app_event_daily set count = count + 1
     where project_id = v_project and day = v_today and event = p_event;
    if found then return true; end if;
    if (select count(*) from public.vibebuild_app_event_daily where project_id = v_project and day = v_today) >= 50 then
        return false;
    end if;
    insert into public.vibebuild_app_event_daily as e (project_id, day, event, count)
    values (v_project, v_today, p_event, 1)
    on conflict (project_id, day, event) do update set count = e.count + 1;
    return true;
end;
$$;

-- What the creator sees for one app over the last p_days days (1 to 90, today included). Null when p_user does not own the project.
-- Metrics: pageviews, visitors, returning (from the daily rollup) and signups (new accounts in the app, platform.end_users,
-- counted by day only). "visitors" and "returning" totals are distinct over the whole window: a visitor hash whose last visit
-- falls in the window, and of those, the ones whose first visit was on an earlier day than the last.
create or replace function public.vibebuild_app_analytics(p_project uuid, p_user text, p_days integer)
returns jsonb
language plpgsql
stable
set search_path = public, pg_temp
as $$
declare
    v_days  integer := greatest(1, least(coalesce(p_days, 7), 90));
    v_today date := (now() at time zone 'utc')::date;
    v_from  date;
    v_apps  text[];
    v_signups jsonb := '[]'::jsonb;
    v_signup_total bigint := 0;
    v_out   jsonb;
begin
    if not exists (select 1 from public.projects p where p.id = p_project and p.creator_id = p_user) then return null; end if;
    v_from := v_today - (v_days - 1);
    select coalesce(array_agg(distinct d.subdomain::text), '{}') into v_apps
      from public.deployments d where d.project_id = p_project and d.status = 'active';

    -- Sign-ups live in the platform schema (the proxy's); skip quietly where it does not exist.
    if to_regclass('platform.end_users') is not null and cardinality(v_apps) > 0 then
        execute $q$
            select coalesce(jsonb_agg(jsonb_build_object('day', day, 'value', n) order by day), '[]'::jsonb), coalesce(sum(n), 0)
              from (select (created_at at time zone 'utc')::date as day, count(*) as n
                      from platform.end_users
                     where app_id = any($1) and created_at >= $2::timestamp at time zone 'utc'
                     group by 1) s
        $q$ into v_signups, v_signup_total using v_apps, v_from;
    end if;

    select jsonb_build_object(
        'from', v_from,
        'to', v_today,
        'since', (select min(day) from public.vibebuild_app_traffic_daily where project_id = p_project),
        'series', jsonb_build_object(
            'pageviews', coalesce((select jsonb_agg(jsonb_build_object('day', day, 'value', pageviews) order by day) from public.vibebuild_app_traffic_daily where project_id = p_project and day >= v_from), '[]'::jsonb),
            'visitors',  coalesce((select jsonb_agg(jsonb_build_object('day', day, 'value', visitors) order by day) from public.vibebuild_app_traffic_daily where project_id = p_project and day >= v_from), '[]'::jsonb),
            'returning', coalesce((select jsonb_agg(jsonb_build_object('day', day, 'value', returning_visitors) order by day) from public.vibebuild_app_traffic_daily where project_id = p_project and day >= v_from), '[]'::jsonb),
            'signups', v_signups),
        'totals', jsonb_build_object(
            'pageviews', coalesce((select sum(pageviews) from public.vibebuild_app_traffic_daily where project_id = p_project and day >= v_from), 0),
            'visitors',  (select count(*) from public.vibebuild_app_visitors where project_id = p_project and last_day >= v_from),
            'returning', (select count(*) from public.vibebuild_app_visitors where project_id = p_project and last_day >= v_from and first_day < last_day),
            'signups', v_signup_total),
        'events', coalesce((select jsonb_agg(jsonb_build_object('name', event, 'count', n) order by n desc, event)
                              from (select event, sum(count) as n from public.vibebuild_app_event_daily
                                     where project_id = p_project and day >= v_from
                                     group by event order by n desc, event limit 10) e), '[]'::jsonb)
    ) into v_out;
    return v_out;
end;
$$;

revoke all on function public.vibebuild_record_app_view(text, text) from public, anon, authenticated;
revoke all on function public.vibebuild_record_app_event(text, text) from public, anon, authenticated;
revoke all on function public.vibebuild_app_analytics(uuid, text, integer) from public, anon, authenticated;
grant execute on function public.vibebuild_record_app_view(text, text) to service_role;
grant execute on function public.vibebuild_record_app_event(text, text) to service_role;
grant execute on function public.vibebuild_app_analytics(uuid, text, integer) to service_role;
