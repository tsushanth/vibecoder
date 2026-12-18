-- Usage of exported Android apps (APKs): installs (first opens), daily opens and APK downloads, per app per UTC day.
-- Additive and idempotent. The Replitor project is shared with SimplyApply: every object here is VibeBuild-specific.
-- Rollback: backend/supabase/rollback/20261217000200_apk_usage.down.sql
--
-- Why: an exported APK loads its pages from inside the APK, so the published-page visit counter never sees it.
-- Privacy: no address, user agent, device id or personal data is stored. An install is a random id made inside the exported app
-- on its first open (localStorage of the app's WebView). The database keeps only sha256(project id + ':apk:' + that id), so the
-- raw id never reaches a table and one phone has unrelated hashes in different apps. An install hash is deleted 180 days after
-- its last open (a phone that comes back after that counts as a new install).
-- Downloads: the API counts each APK file it hands to the creator (the link fetched, or the file returned inline). No address.

create table if not exists public.vibebuild_app_apk_daily (
    project_id uuid    not null references public.projects(id) on delete cascade,
    day        date    not null,
    installs   integer not null default 0 check (installs >= 0),   -- install ids seen for the first time this day
    opens      integer not null default 0 check (opens >= 0),      -- distinct install ids that opened the app this day
    downloads  integer not null default 0 check (downloads >= 0),  -- APK files handed out this day
    primary key (project_id, day)
);

create table if not exists public.vibebuild_app_installs (
    project_id   uuid not null references public.projects(id) on delete cascade,
    install_hash text not null check (install_hash ~ '^[0-9a-f]{32}$'),
    first_day    date not null,
    last_day     date not null,
    primary key (project_id, install_hash)
);
create index if not exists vibebuild_app_installs_last_day on public.vibebuild_app_installs (last_day);

-- Server-side only (service role bypasses RLS). No policies = no access for anon/authenticated.
alter table public.vibebuild_app_apk_daily enable row level security;
alter table public.vibebuild_app_installs enable row level security;
revoke all on table public.vibebuild_app_apk_daily from anon, authenticated;
revoke all on table public.vibebuild_app_installs from anon, authenticated;

-- One open of an exported app. p_iid: 32 hex characters made inside the app. Counts the install on its first open ever and one
-- open per install per UTC day; a second open the same day changes nothing. False when the project does not exist or the id is
-- malformed.
create or replace function public.vibebuild_record_apk_open(p_project uuid, p_iid text)
returns boolean
language plpgsql
set search_path = public, pg_temp
as $$
declare
    v_today date := (now() at time zone 'utc')::date;
    v_hash  text;
    v_new   boolean;
begin
    if p_project is null or p_iid is null or p_iid !~ '^[0-9a-f]{32}$' then return false; end if;
    if not exists (select 1 from public.projects where id = p_project) then return false; end if;
    v_hash := left(encode(sha256(convert_to(p_project::text || ':apk:' || p_iid, 'UTF8')), 'hex'), 32);

    insert into public.vibebuild_app_installs as x (project_id, install_hash, first_day, last_day)
    values (p_project, v_hash, v_today, v_today)
    on conflict (project_id, install_hash) do update set last_day = excluded.last_day
     where x.last_day < excluded.last_day
    returning (xmax = 0) into v_new;
    if not found then return true; end if;               -- already counted today

    insert into public.vibebuild_app_apk_daily as t (project_id, day, installs, opens)
    values (p_project, v_today, case when v_new then 1 else 0 end, 1)
    on conflict (project_id, day) do update
       set installs = t.installs + case when v_new then 1 else 0 end, opens = t.opens + 1;

    -- About once in 500 opens: forget install hashes not seen for 180 days (bounded).
    if random() < 0.002 then
        delete from public.vibebuild_app_installs
         where ctid in (select ctid from public.vibebuild_app_installs where last_day < v_today - 180 limit 5000);
    end if;
    return true;
end;
$$;

-- One APK file handed out for this project.
create or replace function public.vibebuild_record_apk_download(p_project uuid)
returns boolean
language plpgsql
set search_path = public, pg_temp
as $$
declare
    v_today date := (now() at time zone 'utc')::date;
begin
    if p_project is null or not exists (select 1 from public.projects where id = p_project) then return false; end if;
    insert into public.vibebuild_app_apk_daily as t (project_id, day, downloads)
    values (p_project, v_today, 1)
    on conflict (project_id, day) do update set downloads = t.downloads + 1;
    return true;
end;
$$;

-- What the creator sees for one app's APK over the last p_days days (1 to 90, today included). Null when p_user does not own it.
-- totals.installs: first opens in the window; totals.active: distinct installs that opened the app in the window;
-- totals.opens: sum of daily opens (install-days); totals.downloads: APK files handed out.
create or replace function public.vibebuild_app_apk_usage(p_project uuid, p_user text, p_days integer)
returns jsonb
language plpgsql
stable
set search_path = public, pg_temp
as $$
declare
    v_days  integer := greatest(1, least(coalesce(p_days, 7), 90));
    v_today date := (now() at time zone 'utc')::date;
    v_from  date;
begin
    if not exists (select 1 from public.projects p where p.id = p_project and p.creator_id = p_user) then return null; end if;
    v_from := v_today - (v_days - 1);
    return jsonb_build_object(
        'from', v_from,
        'to', v_today,
        'series', jsonb_build_object(
            'installs',  coalesce((select jsonb_agg(jsonb_build_object('day', day, 'value', installs) order by day) from public.vibebuild_app_apk_daily where project_id = p_project and day >= v_from), '[]'::jsonb),
            'opens',     coalesce((select jsonb_agg(jsonb_build_object('day', day, 'value', opens) order by day) from public.vibebuild_app_apk_daily where project_id = p_project and day >= v_from), '[]'::jsonb),
            'downloads', coalesce((select jsonb_agg(jsonb_build_object('day', day, 'value', downloads) order by day) from public.vibebuild_app_apk_daily where project_id = p_project and day >= v_from), '[]'::jsonb)),
        'totals', jsonb_build_object(
            'installs',  coalesce((select sum(installs) from public.vibebuild_app_apk_daily where project_id = p_project and day >= v_from), 0),
            'active',    (select count(*) from public.vibebuild_app_installs where project_id = p_project and last_day >= v_from),
            'opens',     coalesce((select sum(opens) from public.vibebuild_app_apk_daily where project_id = p_project and day >= v_from), 0),
            'downloads', coalesce((select sum(downloads) from public.vibebuild_app_apk_daily where project_id = p_project and day >= v_from), 0))
    );
end;
$$;

revoke all on function public.vibebuild_record_apk_open(uuid, text) from public, anon, authenticated;
revoke all on function public.vibebuild_record_apk_download(uuid) from public, anon, authenticated;
revoke all on function public.vibebuild_app_apk_usage(uuid, text, integer) from public, anon, authenticated;
grant execute on function public.vibebuild_record_apk_open(uuid, text) to service_role;
grant execute on function public.vibebuild_record_apk_download(uuid) to service_role;
grant execute on function public.vibebuild_app_apk_usage(uuid, text, integer) to service_role;
