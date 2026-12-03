-- Reverses 20261129000000_deployments_hide_promo_bar.sql. Turn VIBEBUILD_PROMO_BAR_CONTROL off on the API and the deploy server first
-- (a missing column makes the deploy server show the bar and the API offer no control). Dropping the column forgets who hid the bar.
-- The row level security and revoke in the up migration are deliberately NOT undone: they are the intended access pattern for the table.
alter table public.deployments drop column if exists hide_promo_bar;
