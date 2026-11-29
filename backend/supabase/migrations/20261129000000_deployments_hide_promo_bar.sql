-- Lets the creator of a published app hide the "Built with VibeBuild" bar. Default false: every existing and new app keeps the bar.
-- Read by the deploy server only while VIBEBUILD_PROMO_BAR_CONTROL is on. Additive and nullable-safe: no backfill needed.
alter table public.deployments add column if not exists hide_promo_bar boolean not null default false;
