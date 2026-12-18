-- Supabase project Replitor (owvvrljdfnhntwedepkl, shared with elevate-careers): pins search_path on the 5 public functions the security advisor flagged as
-- role-mutable (lint 0011). Already applied on 2026-12-18 with apply_migration (pin_function_search_path_20261218);
-- this file keeps the repo in step with the database.
-- Search path: public, extensions, pg_temp (the schemas the API roles already use, minus "$user"; pg_temp last so a
-- temp table cannot shadow a real one). Each body was checked: every bare name was matched against the catalog and the
-- few hits read by hand; bare names resolve in public, extensions or pg_catalog, other schemas are written out
-- (auth.uid()), and no flagged function is fired by an auth or storage trigger.
-- Skipped, left unpinned: feed_penalty(integer), feed_rank_cap(), feed_rank_step(): IMMUTABLE LANGUAGE sql constants that touch no table, so search_path cannot change them; a SET clause would stop the planner inlining them in the job-feed ranking.
-- Metadata only, safe to run more than once. Undo: ../rollback/20261218180000_pin_function_search_path.down.sql.

BEGIN;
ALTER FUNCTION public.add_purchased_coins(p_user_id character varying, p_amount integer, p_reason character varying, p_platform character varying, p_iap_transaction_id character varying) SET search_path = public, extensions, pg_temp;
ALTER FUNCTION public.increment_ai_calls(uid uuid) SET search_path = public, extensions, pg_temp;
ALTER FUNCTION public.recompute_company_rank(company_keys text[]) SET search_path = public, extensions, pg_temp;
ALTER FUNCTION public.spend_coins(p_user_id character varying, p_amount integer, p_reason character varying, p_game_id uuid, p_creator_id character varying, p_platform character varying) SET search_path = public, extensions, pg_temp;
ALTER FUNCTION public.update_updated_at_column() SET search_path = public, extensions, pg_temp;
COMMIT;
