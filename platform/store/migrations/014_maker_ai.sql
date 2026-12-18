-- Per-maker AI budgets (vibe-proxy/makerBudget.js). The VibeBuild backend tells the proxy which account made each app (its opaque user
-- id, never an email) and that account's tier, through POST /admin/apps/:app/owner when it registers an app. The proxy sums the AI spend
-- of all apps of one maker per UTC day (counters in platform.limiter_counters) and refuses their apps past the tier's budget.
-- maker_ai_warnings holds the "you have used 80% today" notices the backend picks up and sends to the maker, once per maker per day.
-- Additive: without rows nothing changes (apps with no known maker keep only their own cap and the platform backstop).
create table if not exists platform.app_owners (
    app_id     text primary key references platform.apps(app_id) on delete cascade,
    owner      text not null check (owner ~ '^[A-Za-z0-9_.:-]{1,128}$'),
    tier       text not null default 'free' check (tier in ('free', 'pro', 'team')),
    updated_at timestamptz not null default now()
);
create index if not exists app_owners_owner on platform.app_owners (owner);

create table if not exists platform.maker_ai_warnings (
    owner         text not null check (owner ~ '^[A-Za-z0-9_.:-]{1,128}$'),
    day           date not null,
    spent_micros  bigint not null,
    budget_micros bigint not null,
    created_at    timestamptz not null default now(),
    sent_at       timestamptz,
    primary key (owner, day)
);

grant select, insert, update, delete on platform.app_owners to vibe_proxy;
grant select, insert, update, delete on platform.maker_ai_warnings to vibe_proxy;
alter table platform.app_owners enable row level security;
alter table platform.maker_ai_warnings enable row level security;
drop policy if exists proxy_all on platform.app_owners;
create policy proxy_all on platform.app_owners to vibe_proxy using (true) with check (true);
drop policy if exists proxy_all on platform.maker_ai_warnings;
create policy proxy_all on platform.maker_ai_warnings to vibe_proxy using (true) with check (true);
