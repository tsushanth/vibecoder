-- The maker of each app (auth/maker.js): a keyed hash of the address the maker signs in to VibeBuild with, never the address. Written
-- by the VibeBuild backend through the admin API when it registers an app (preview and published). Read when an end user signs in, to
-- mark the maker's own session. Additive; dropping the table only turns the maker flag off.
create table if not exists platform.app_makers (
    app_id     text primary key references platform.apps(app_id) on delete cascade,
    maker_tag  bytea not null check (length(maker_tag) = 32),
    updated_at timestamptz not null default now()
);

grant select, insert, update, delete on platform.app_makers to vibe_proxy;
alter table platform.app_makers enable row level security;
drop policy if exists proxy_all on platform.app_makers;
create policy proxy_all on platform.app_makers to vibe_proxy using (true) with check (true);
