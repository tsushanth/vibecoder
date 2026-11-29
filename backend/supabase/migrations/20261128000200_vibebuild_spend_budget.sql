-- PROPOSED, NOT APPLIED. Review, then apply by hand in the Supabase project the API uses BEFORE setting VIBEBUILD_BUDGET_MODE=enforce.
--
-- Why: the global daily spend budget of VibeBuild (backend/lib/costGuard.js). Every costed call (generate, retry, tweak, plan, suggest
-- ideas) books its list price here before it spends; the call is refused once the day's total would pass the ceiling the backend
-- sends (never above the ceiling written in code). The counters live in the database so the ceiling holds across restarts and
-- machines. Additive and idempotent; new objects only (the project is shared with other apps: nothing existing is touched).
--
-- Without this migration: VIBEBUILD_BUDGET_MODE=report (the default) keeps working and only logs "budget store unusable";
-- enforce mode FAILS CLOSED (costed routes answer 503) until it is applied.
--
-- Money is stored in micro-USD (1 USD = 1,000,000) as integers. One small row per UTC day.
-- Access: service role only (RLS on, every privilege removed from anon / authenticated / PUBLIC, functions executable by service_role).
--
-- Operator pause: one row in public.vibebuild_spend_control (name = 'pause'); the runbook is kept outside the repository.
--
-- Verify afterwards (no rows expected):
--   select grantee, table_name, privilege_type from information_schema.role_table_grants
--    where table_schema = 'public' and table_name in ('vibebuild_spend_daily','vibebuild_spend_control') and grantee in ('anon','authenticated','PUBLIC');
-- ROLLBACK: backend/supabase/rollback/20261128000200_vibebuild_spend_budget.down.sql

begin;

create table if not exists public.vibebuild_spend_daily (
    day          date    primary key,
    booked_micro bigint  not null default 0 check (booked_micro >= 0),
    calls        bigint  not null default 0 check (calls >= 0),
    by_kind      jsonb   not null default '{}'::jsonb,
    by_pool      jsonb   not null default '{}'::jsonb,   -- 'est' (established accounts), 'new', 'bot': each pool has its own cap inside the ceiling
    marks        text[]  not null default '{}',         -- 'alert_warn', 'alert_cap': one alert per day across machines
    updated_at   timestamptz not null default now()
);

create table if not exists public.vibebuild_spend_control (
    name       text primary key check (name = 'pause'),
    paused     boolean not null default false,
    reason     text,
    updated_at timestamptz not null default now()
);
insert into public.vibebuild_spend_control (name) values ('pause') on conflict (name) do nothing;

-- Upgrade path: a database where an earlier version of this file was applied has the table without by_pool (and with the 4/3-argument
-- functions). `create table if not exists` leaves it alone, so the column is added here; existing rows get the empty default (their pool
-- history is simply unknown, the day's total is untouched). Idempotent.
alter table public.vibebuild_spend_daily add column if not exists by_pool jsonb not null default '{}'::jsonb;
-- The earlier signatures are replaced by the pool-aware ones below; dropping them leaves exactly one function per name.
drop function if exists public.vibebuild_spend_book(date, bigint, bigint, text);
drop function if exists public.vibebuild_spend_release(date, bigint, text);

-- One row per BUILD that holds a booking (generate, retry): lets the existing sweep give the booking back when the build never produced anything.
create table if not exists public.vibebuild_spend_holds (
    project_id uuid primary key,
    day        date   not null,
    micro      bigint not null check (micro > 0),
    kind       text   not null,
    pool       text,
    created_at timestamptz not null default now()
);
alter table public.vibebuild_spend_holds enable row level security;
revoke all on table public.vibebuild_spend_holds from public, anon, authenticated;

alter table public.vibebuild_spend_daily enable row level security;
alter table public.vibebuild_spend_control enable row level security;
revoke all on table public.vibebuild_spend_daily from public, anon, authenticated;
revoke all on table public.vibebuild_spend_control from public, anon, authenticated;

-- Books p_micro for one call. Atomic: the UPDATE re-checks the ceiling AND the pool cap after taking the row lock, so parallel callers
-- cannot pass either. p_pool / p_pool_cap_micro are optional (null = no pool cap). Answers ok, or why not: paused, global_cap, pool_cap.
create or replace function public.vibebuild_spend_book(p_day date, p_micro bigint, p_cap_micro bigint, p_kind text, p_pool text default null, p_pool_cap_micro bigint default null)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
    v_booked bigint;
    v_paused boolean;
    v_pool_booked bigint;
begin
    if p_micro is null or p_micro < 0 or p_cap_micro is null or p_cap_micro < 0 or p_kind is null or p_kind !~ '^[a-z_]{1,24}$'
       or (p_pool is not null and p_pool !~ '^[a-z_]{1,24}$') or (p_pool is not null and (p_pool_cap_micro is null or p_pool_cap_micro < 0)) then
        raise exception 'invalid arguments';
    end if;
    insert into public.vibebuild_spend_daily (day) values (p_day) on conflict (day) do nothing;
    select paused into v_paused from public.vibebuild_spend_control where name = 'pause';
    if coalesce(v_paused, false) then
        select booked_micro into v_booked from public.vibebuild_spend_daily where day = p_day;
        return jsonb_build_object('ok', false, 'reason', 'paused', 'booked', v_booked);
    end if;
    update public.vibebuild_spend_daily
       set booked_micro = booked_micro + p_micro,
           calls = calls + 1,
           by_kind = jsonb_set(by_kind, array[p_kind], to_jsonb(coalesce((by_kind ->> p_kind)::bigint, 0) + p_micro)),
           by_pool = case when p_pool is null then by_pool
                          else jsonb_set(by_pool, array[p_pool], to_jsonb(coalesce((by_pool ->> p_pool)::bigint, 0) + p_micro)) end,
           updated_at = now()
     where day = p_day
       and booked_micro + p_micro <= p_cap_micro
       and (p_pool is null or coalesce((by_pool ->> p_pool)::bigint, 0) + p_micro <= p_pool_cap_micro)
    returning booked_micro into v_booked;
    if found then
        return jsonb_build_object('ok', true, 'booked', v_booked);
    end if;
    select booked_micro, coalesce((by_pool ->> p_pool)::bigint, 0) into v_booked, v_pool_booked from public.vibebuild_spend_daily where day = p_day;
    if v_booked + p_micro > p_cap_micro then
        return jsonb_build_object('ok', false, 'reason', 'global_cap', 'booked', v_booked);
    end if;
    return jsonb_build_object('ok', false, 'reason', 'pool_cap', 'booked', v_booked);
end;
$$;

-- Gives a booking back (the call never started). Never goes below zero.
create or replace function public.vibebuild_spend_release(p_day date, p_micro bigint, p_kind text, p_pool text default null)
returns void
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
    if p_micro is null or p_micro < 0 or p_kind is null or p_kind !~ '^[a-z_]{1,24}$' or (p_pool is not null and p_pool !~ '^[a-z_]{1,24}$') then
        raise exception 'invalid arguments';
    end if;
    update public.vibebuild_spend_daily
       set booked_micro = greatest(0, booked_micro - p_micro),
           calls = greatest(0, calls - 1),
           by_kind = jsonb_set(by_kind, array[p_kind], to_jsonb(greatest(0, coalesce((by_kind ->> p_kind)::bigint, 0) - p_micro))),
           by_pool = case when p_pool is null then by_pool
                          else jsonb_set(by_pool, array[p_pool], to_jsonb(greatest(0, coalesce((by_pool ->> p_pool)::bigint, 0) - p_micro))) end,
           updated_at = now()
     where day = p_day;
end;
$$;

create or replace function public.vibebuild_spend_get(p_day date)
returns jsonb
language sql
stable
security definer
set search_path = public, pg_temp
as $$
    select jsonb_build_object(
        'booked', coalesce((select booked_micro from public.vibebuild_spend_daily where day = p_day), 0),
        'calls', coalesce((select calls from public.vibebuild_spend_daily where day = p_day), 0),
        'by_kind', coalesce((select by_kind from public.vibebuild_spend_daily where day = p_day), '{}'::jsonb),
        'by_pool', coalesce((select by_pool from public.vibebuild_spend_daily where day = p_day), '{}'::jsonb),
        'paused', coalesce((select paused from public.vibebuild_spend_control where name = 'pause'), false));
$$;

-- True for exactly the first caller per (day, key): that caller sends the alert.
create or replace function public.vibebuild_spend_mark(p_day date, p_key text)
returns boolean
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare v_marks text[];
begin
    if p_key is null or p_key !~ '^[a-z_]{1,24}$' then raise exception 'invalid arguments'; end if;
    insert into public.vibebuild_spend_daily (day) values (p_day) on conflict (day) do nothing;
    update public.vibebuild_spend_daily set marks = array_append(marks, p_key), updated_at = now()
     where day = p_day and not (p_key = any (marks))
    returning marks into v_marks;
    return found;
end;
$$;

-- Registers the booking a build holds (so it can be given back if the build never produces anything).
create or replace function public.vibebuild_spend_hold(p_project uuid, p_day date, p_micro bigint, p_kind text, p_pool text default null)
returns void
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
    if p_project is null or p_micro is null or p_micro <= 0 or p_kind is null or p_kind !~ '^[a-z_]{1,24}$' or (p_pool is not null and p_pool !~ '^[a-z_]{1,24}$') then
        raise exception 'invalid arguments';
    end if;
    insert into public.vibebuild_spend_holds (project_id, day, micro, kind, pool) values (p_project, p_day, p_micro, p_kind, p_pool) on conflict (project_id) do nothing;
end;
$$;

-- Gives back the booking a build holds, exactly once (true when this call released it, false when there was none or it was already released).
create or replace function public.vibebuild_spend_release_hold(p_project uuid)
returns boolean
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare h public.vibebuild_spend_holds%rowtype;
begin
    delete from public.vibebuild_spend_holds where project_id = p_project returning * into h;
    if not found then return false; end if;
    perform public.vibebuild_spend_release(h.day, h.micro, h.kind, h.pool);
    return true;
end;
$$;

-- The sweep (called by the existing cleanup route and the API's own interval). For every hold older than p_minutes:
--   the build is still 'building', or failed with a reason that means it never produced anything (DISPATCH_ERROR, TIMEOUT_STUCK, RETRY_EXHAUSTED)
--     -> the booking is released;
--   anything else (ready, or failed after the worker ran) -> the money was spent: the hold is just dropped.
create or replace function public.vibebuild_spend_sweep(p_minutes integer)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
    h public.vibebuild_spend_holds%rowtype;
    v_status text;
    v_reason text;
    v_released integer := 0;
    v_settled integer := 0;
begin
    if p_minutes is null or p_minutes < 1 then raise exception 'invalid arguments'; end if;
    for h in delete from public.vibebuild_spend_holds where created_at < now() - make_interval(mins => p_minutes) returning * loop
        select to_jsonb(p) ->> 'status', coalesce(to_jsonb(p) ->> 'error_reason', '') into v_status, v_reason from public.projects p where p.id = h.project_id;
        if not found or v_status = 'building' or (v_status = 'failed' and v_reason ~ '^(DISPATCH_ERROR|TIMEOUT_STUCK|RETRY_EXHAUSTED)') then
            perform public.vibebuild_spend_release(h.day, h.micro, h.kind, h.pool);
            v_released := v_released + 1;
        else
            v_settled := v_settled + 1;
        end if;
    end loop;
    return jsonb_build_object('released', v_released, 'settled', v_settled);
end;
$$;

revoke all on function public.vibebuild_spend_book(date, bigint, bigint, text, text, bigint) from public, anon, authenticated;
revoke all on function public.vibebuild_spend_release(date, bigint, text, text) from public, anon, authenticated;
revoke all on function public.vibebuild_spend_get(date) from public, anon, authenticated;
revoke all on function public.vibebuild_spend_hold(uuid, date, bigint, text, text) from public, anon, authenticated;
revoke all on function public.vibebuild_spend_release_hold(uuid) from public, anon, authenticated;
revoke all on function public.vibebuild_spend_sweep(integer) from public, anon, authenticated;
revoke all on function public.vibebuild_spend_mark(date, text) from public, anon, authenticated;
grant execute on function public.vibebuild_spend_book(date, bigint, bigint, text, text, bigint) to service_role;
grant execute on function public.vibebuild_spend_release(date, bigint, text, text) to service_role;
grant execute on function public.vibebuild_spend_get(date) to service_role;
grant execute on function public.vibebuild_spend_hold(uuid, date, bigint, text, text) to service_role;
grant execute on function public.vibebuild_spend_release_hold(uuid) to service_role;
grant execute on function public.vibebuild_spend_sweep(integer) to service_role;
grant execute on function public.vibebuild_spend_mark(date, text) to service_role;

commit;
