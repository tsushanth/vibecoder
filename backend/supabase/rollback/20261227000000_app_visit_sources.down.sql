-- Rollback of 20261227000000_app_visit_sources.sql. Roll the deploy server back first (it calls the function; until then a missing
-- function only trips the visitor-analytics alarm, visit counts are not affected).
drop function if exists public.vibebuild_record_app_visit_source(text, text);
drop table if exists public.vibebuild_app_visit_sources;
