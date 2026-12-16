-- Autopilot v1 (docs/AUTOPILOT.md): per-app goal setting, one proposal a week, the creator approves, the change is made as a normal
-- version, and 7 days later the goal metric before and after is stored. Server side only (service role).
-- Additive and idempotent. Until it is applied every Autopilot route answers 503 "not available" and the sweep does nothing.
-- Holds no visitor data: only the app's daily rollups are read (vibebuild_app_traffic_daily / vibebuild_app_visitors / platform.end_users),
-- and only two numbers per window are stored. Proposal text is the model's suggestion for the creator's own app.
-- Rollback: backend/supabase/rollback/20261218000000_autopilot.down.sql

create table if not exists public.vibebuild_autopilot_settings (
    project_id uuid primary key references public.projects(id) on delete cascade,
    user_id    text not null,
    enabled    boolean not null default false,
    goal       text not null default 'visitors' check (goal in ('visitors', 'signups', 'returning')),
    lang       text,                                   -- the creator's UI language when they switched it on (proposal language)
    created_at timestamptz not null default now(),
    updated_at timestamptz not null default now()
);
create index if not exists vibebuild_autopilot_settings_enabled_idx on public.vibebuild_autopilot_settings (enabled) where enabled;

create table if not exists public.vibebuild_autopilot_proposals (
    id            uuid primary key default gen_random_uuid(),
    project_id    uuid not null references public.projects(id) on delete cascade,
    user_id       text not null,
    goal          text not null check (goal in ('visitors', 'signups', 'returning')),
    week          date not null,                       -- Monday (UTC) of the week the proposal belongs to: one per app per week
    status        text not null default 'proposed'
                  check (status in ('proposed', 'making', 'made', 'skipped', 'expired', 'failed', 'reverted', 'measured', 'dropped')),
    change_text   text not null check (char_length(change_text) between 8 and 600),   -- exactly what the change endpoint receives
    change_en     text,                                                                 -- English copy, checked by the rules in code
    reason        text not null check (char_length(reason) between 8 and 400),
    risk          text not null check (risk in ('copy', 'layout', 'feature')),
    lang          text,
    sha_before    text,
    sha_after     text,
    -- metric windows (UTC days, both ends included) and their two numbers: the goal metric and unique visitors
    before_from   date, before_to date, before_value integer, before_visitors integer,
    after_from    date, after_to  date, after_value  integer, after_visitors  integer,
    verdict       text check (verdict in ('too_few', 'early', 'clear')),
    manual_change boolean not null default false,      -- the creator changed the app during the 7 days after
    model         text,
    input_tokens  integer,
    output_tokens integer,
    cost_usd      numeric(10, 6),
    error_code    text,
    notified_at   timestamptz,
    decided_at    timestamptz,
    made_at       timestamptz,
    measured_at   timestamptz,
    reverted_at   timestamptz,
    created_at    timestamptz not null default now(),
    updated_at    timestamptz not null default now(),
    unique (project_id, week)
);
-- Never two open experiments on one app.
create unique index if not exists vibebuild_autopilot_one_open_idx on public.vibebuild_autopilot_proposals (project_id)
    where status in ('proposed', 'making', 'made');
create index if not exists vibebuild_autopilot_proposals_status_idx on public.vibebuild_autopilot_proposals (status, created_at desc);
create index if not exists vibebuild_autopilot_proposals_user_idx on public.vibebuild_autopilot_proposals (user_id, created_at desc);

alter table public.vibebuild_autopilot_settings enable row level security;
alter table public.vibebuild_autopilot_proposals enable row level security;
revoke all on table public.vibebuild_autopilot_settings from anon, authenticated;
revoke all on table public.vibebuild_autopilot_proposals from anon, authenticated;

-- The goal metric and unique visitors of one app for a window of UTC days [p_from, p_to].
--   visitors:  visitor hashes active in the window (first visit on or before p_to, last visit on or after p_from)
--   returning: of those, the ones seen on more than one day
--   signups:   new accounts in the app created in the window (platform.end_users), 0 where the platform schema is missing
-- The visitor table keeps only a first and a last day per visitor, so a window in the past is approximate for visitors who came back
-- after it; Autopilot reads each window as soon as it ends, where the numbers are exact up to that day.
create or replace function public.vibebuild_autopilot_metric(p_project uuid, p_from date, p_to date)
returns jsonb
language plpgsql
stable
security definer   -- reads platform.end_users, which service_role cannot (same as 20261217000300); executable by service_role only
set search_path = public, pg_temp
as $$
declare
    v_apps text[];
    v_signups bigint := 0;
begin
    if p_project is null or p_from is null or p_to is null or p_to < p_from or p_to - p_from > 90 then return null; end if;
    select coalesce(array_agg(distinct d.subdomain::text), '{}') into v_apps
      from public.deployments d where d.project_id = p_project and d.status = 'active';
    if to_regclass('platform.end_users') is not null and cardinality(v_apps) > 0 then
        execute $q$ select count(*) from platform.end_users
                     where app_id = any($1) and created_at >= $2::timestamp at time zone 'utc' and created_at < ($3 + 1)::timestamp at time zone 'utc' $q$
           into v_signups using v_apps, p_from, p_to;
    end if;
    return jsonb_build_object(
        'visitors',  (select count(*) from public.vibebuild_app_visitors where project_id = p_project and first_day <= p_to and last_day >= p_from),
        'returning', (select count(*) from public.vibebuild_app_visitors where project_id = p_project and first_day <= p_to and last_day >= p_from and first_day < last_day),
        'signups', v_signups,
        'pageviews', coalesce((select sum(pageviews) from public.vibebuild_app_traffic_daily where project_id = p_project and day between p_from and p_to), 0)
    );
end;
$$;
revoke all on function public.vibebuild_autopilot_metric(uuid, date, date) from public, anon, authenticated;
grant execute on function public.vibebuild_autopilot_metric(uuid, date, date) to service_role;

-- The notification job's log gets a third message type.
do $$ begin
    if to_regclass('public.next_step_notifications') is not null then
        alter table public.next_step_notifications drop constraint if exists next_step_notifications_kind_check;
        alter table public.next_step_notifications add constraint next_step_notifications_kind_check check (kind in ('next_step', 'weekly_visitors', 'autopilot'));
    end if;
exception when undefined_column then null; end $$;
