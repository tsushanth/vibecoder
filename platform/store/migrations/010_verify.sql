-- vibe.verify: metering ledger, per-project settings and the suppression list. NOT charging: nothing here prices or bills anything.
-- (Owner rule 2026-11-25: no charging until critical mass. The ledger is the meter the later billing job would read.)
--
--  verify_app_settings  one row per project: `unlocked` stays false until the creator is verified (email or phone), set by the backend through
--                       the admin API; `overrides` holds per-project quota changes (keys validated in verify/quotas.js).
--  verify_ledger        one row per call that did provider work: project, kind, outcome, billable units, estimated provider cost, day.
--                       billable_units is 1 only for a find that returned a verified-ok address (the "pay only on success" unit) and is a
--                       count, not a charge. No address, business name, IP or page text is stored: address_hash is a keyed HMAC.
--  verify_suppressions  platform-wide list of address hashes that bounced, complained, unsubscribed or were removed by the operator.
--                       find never returns them and verify answers "invalid (suppressed)".
-- Row level security is on and only the proxy's role may touch these tables, like the others.
create table if not exists platform.verify_app_settings (
    app_id     text primary key references platform.apps(app_id) on delete cascade,
    unlocked   boolean not null default false,
    overrides  jsonb not null default '{}'::jsonb check (jsonb_typeof(overrides) = 'object'),
    updated_at timestamptz not null default now()
);

create table if not exists platform.verify_ledger (
    id              bigserial primary key,
    app_id          text   not null references platform.apps(app_id) on delete cascade,
    day             date   not null,
    kind            text   not null check (kind in ('verify_email', 'find')),
    outcome         text   not null check (outcome in ('ok', 'risky', 'invalid', 'unknown', 'not_found', 'suppressed', 'unavailable', 'provider_error')),
    billable_units  int    not null default 0 check (billable_units between 0 and 1),
    est_cost_micros bigint not null default 0 check (est_cost_micros >= 0),
    verifier_calls  smallint not null default 0 check (verifier_calls >= 0),
    search_calls    smallint not null default 0 check (search_calls >= 0),
    address_hash    text check (address_hash ~ '^[0-9a-f]{64}$'),
    created_at      timestamptz not null default now(),
    check (billable_units = 0 or (kind = 'find' and outcome = 'ok'))
);
create index if not exists verify_ledger_app_day on platform.verify_ledger (app_id, day);
create index if not exists verify_ledger_app_hash on platform.verify_ledger (app_id, address_hash, day) where address_hash is not null;

create table if not exists platform.verify_suppressions (
    address_hash  text primary key check (address_hash ~ '^[0-9a-f]{64}$'),
    reason        text not null check (reason in ('bounced', 'complained', 'unsubscribed', 'operator')),
    source_app_id text,
    created_at    timestamptz not null default now()
);

grant select, insert, update, delete on platform.verify_app_settings, platform.verify_ledger, platform.verify_suppressions to vibe_proxy;
grant usage, select on all sequences in schema platform to vibe_proxy;

do $$ declare t text; begin
    foreach t in array array['verify_app_settings', 'verify_ledger', 'verify_suppressions'] loop
        execute format('alter table platform.%I enable row level security', t);
        execute format('drop policy if exists proxy_all on platform.%I', t);
        execute format('create policy proxy_all on platform.%I to vibe_proxy using (true) with check (true)', t);
    end loop;
end $$;
