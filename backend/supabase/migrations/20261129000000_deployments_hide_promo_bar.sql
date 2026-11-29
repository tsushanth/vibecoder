-- Lets the creator of a published app hide the "Built with VibeBuild" bar. Default false: every existing and new app keeps the bar.
-- Read by the deploy server and written by the API only while VIBEBUILD_PROMO_BAR_CONTROL is on. Additive and idempotent; no backfill needed.
-- The Replitor project is shared with SimplyApply, so nothing here touches any other table.
alter table public.deployments add column if not exists hide_promo_bar boolean not null default false;

-- Server-side only, like the other tables here: the API and the deploy server use the service role, which bypasses RLS. With RLS on and no
-- policies, anon and authenticated get no rows, and the default table grants are removed too, so the setting cannot be flipped with the
-- public key. Both statements are idempotent. Nothing in the web, Android or platform code reads this table with a user key.
alter table public.deployments enable row level security;
revoke all on table public.deployments from anon, authenticated;

-- Verify after applying (expect: relrowsecurity = true, and no rows for anon or authenticated):
--   select relrowsecurity from pg_class where oid = 'public.deployments'::regclass;
--   select grantee, privilege_type from information_schema.role_table_grants
--    where table_schema = 'public' and table_name = 'deployments' and grantee in ('anon', 'authenticated');
--   select column_name, column_default, is_nullable from information_schema.columns
--    where table_schema = 'public' and table_name = 'deployments' and column_name = 'hide_promo_bar';
