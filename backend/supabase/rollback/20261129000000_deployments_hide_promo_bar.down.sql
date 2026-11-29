-- Reverses 20261129000000_deployments_hide_promo_bar.sql. Turn VIBEBUILD_PROMO_BAR_CONTROL off on the API and the deploy server first
-- (a missing column makes the deploy server fall back to showing the bar). Dropping the column forgets who hid it.
alter table public.deployments drop column if exists hide_promo_bar;
