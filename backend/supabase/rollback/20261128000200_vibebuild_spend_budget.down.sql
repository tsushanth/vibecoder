-- Reverses 20261128000200_vibebuild_spend_budget.sql. Set VIBEBUILD_BUDGET_MODE=report (or off) on vibecoder-api FIRST: in enforce mode,
-- dropping these functions makes every costed route answer 503 (fail closed). Dropping the tables loses the day's spend counters.
drop function if exists public.vibebuild_spend_sweep(integer);
drop function if exists public.vibebuild_spend_release_hold(uuid);
drop function if exists public.vibebuild_spend_hold(uuid, date, bigint, text, text);
drop function if exists public.vibebuild_spend_mark(date, text);
drop function if exists public.vibebuild_spend_get(date);
drop function if exists public.vibebuild_spend_release(date, bigint, text, text);
drop function if exists public.vibebuild_spend_book(date, bigint, bigint, text, text, bigint);
drop table if exists public.vibebuild_spend_holds;
drop table if exists public.vibebuild_spend_control;
drop table if exists public.vibebuild_spend_daily;
