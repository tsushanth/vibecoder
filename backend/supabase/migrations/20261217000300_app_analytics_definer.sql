-- vibebuild_app_analytics reads platform.end_users (sign-ups), but the API calls it as service_role, which has no USAGE on schema
-- platform: every creator read failed with 42501 "permission denied for schema platform" (GET /api/projects/:id/analytics -> 503).
-- The function already checks that p_user owns the project, has a fixed search_path and is executable only by service_role, so it
-- runs as its owner. Applied in production 2026-12-16 ~23:40 UTC.
-- Rollback: backend/supabase/rollback/20261217000300_app_analytics_definer.down.sql
alter function public.vibebuild_app_analytics(uuid, text, integer) security definer;
revoke all on function public.vibebuild_app_analytics(uuid, text, integer) from public, anon, authenticated;
grant execute on function public.vibebuild_app_analytics(uuid, text, integer) to service_role;
