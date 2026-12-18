-- Reverses 20261216000000_app_visitor_analytics.sql. Roll the API and deploy server back first (both fail soft without these
-- objects, but would report the failure). Dropping the tables loses the visitor counts and event counts.
drop function if exists public.vibebuild_app_analytics(uuid, text, integer);
drop function if exists public.vibebuild_record_app_event(text, text);
drop function if exists public.vibebuild_record_app_view(text, text);
drop table if exists public.vibebuild_app_event_daily;
drop table if exists public.vibebuild_app_visitors;
drop table if exists public.vibebuild_app_traffic_daily;
