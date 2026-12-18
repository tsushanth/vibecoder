-- Stripe Connect: which connected Stripe account (Standard, direct charges) an app sells through. Only the account id is kept,
-- never a creator key: checkout uses the platform key with the Stripe-Account header. Rows are written by the VibeBuild backend
-- through the admin API (project app and its subdomain apps, like keys) and changed by the platform Connect webhook
-- (account.updated, account.application.deauthorized). account_id is not unique: one creator may sell from several apps.
create table if not exists platform.stripe_connections (
    app_id            text primary key references platform.apps(app_id) on delete cascade,
    account_id        text not null check (account_id ~ '^acct_[A-Za-z0-9]{1,64}$'),
    livemode          boolean not null,
    charges_enabled   boolean not null default false,
    details_submitted boolean not null default false,
    updated_at        timestamptz not null default now()
);
create index if not exists stripe_connections_account on platform.stripe_connections (account_id);

grant select, insert, update, delete on platform.stripe_connections to vibe_proxy;
alter table platform.stripe_connections enable row level security;
drop policy if exists proxy_all on platform.stripe_connections;
create policy proxy_all on platform.stripe_connections to vibe_proxy using (true) with check (true);
