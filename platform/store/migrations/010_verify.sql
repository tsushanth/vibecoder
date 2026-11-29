-- vibe.verify: metering ledger, per-project settings and suppression lists. Nothing here prices or bills anything: the ledger is a meter.
--
--  verify_app_settings  one row per project: `declared` (the deployed app uses vibe.verify) and `unlocked` (declared AND its creator is
--                       verified by a confirmed email or phone), both set by the backend through the admin API; `overrides` holds
--                       per-project quota changes (keys validated in verify/quotas.js).
--  verify_ledger        one row per call that did provider work: project, kind, outcome, billable units, estimated provider cost, day.
--                       billable_units is 1 only for a find that returned a verified-ok address (the "pay only on success" unit) and is a
--                       count, not a charge. No address, business name, IP or page text is stored: address_hash is a keyed HMAC.
--  verify_app_suppressions  addresses a PROJECT reported as bounced, complained or unsubscribed: they change only that project's answers.
--  verify_suppressions  platform-wide list of address hashes, written only by the operator (removal requests, known hard bounces) and never
--                       by an app. find never returns them and email answers like any dead mailbox.
--  Retention: verify_purge (store method, run daily) clears address_hash from ledger rows older than 90 days and drops project
--  suppressions older than 180 days. Rotating VIBE_MASTER_KEY changes every hash, which empties both lists in effect.
-- Row level security is on and only the proxy's role may touch these tables, like the others.
create table if not exists platform.verify_app_settings (
    app_id     text primary key references platform.apps(app_id) on delete cascade,
    declared   boolean not null default false,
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

create table if not exists platform.verify_app_suppressions (
    app_id       text not null references platform.apps(app_id) on delete cascade,
    address_hash text not null check (address_hash ~ '^[0-9a-f]{64}$'),
    reason       text not null check (reason in ('bounced', 'complained', 'unsubscribed')),
    created_at   timestamptz not null default now(),
    primary key (app_id, address_hash)
);

grant select, insert, update, delete on platform.verify_app_settings, platform.verify_ledger, platform.verify_suppressions, platform.verify_app_suppressions to vibe_proxy;
grant usage, select on all sequences in schema platform to vibe_proxy;

do $$ declare t text; begin
    foreach t in array array['verify_app_settings', 'verify_ledger', 'verify_suppressions', 'verify_app_suppressions'] loop
        execute format('alter table platform.%I enable row level security', t);
        execute format('drop policy if exists proxy_all on platform.%I', t);
        execute format('create policy proxy_all on platform.%I to vibe_proxy using (true) with check (true)', t);
    end loop;
end $$;
