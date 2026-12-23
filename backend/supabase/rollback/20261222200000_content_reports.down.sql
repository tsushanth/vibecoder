-- Rollback of 20261222200000_content_reports.sql. Deletes every stored report: copy them first if any are still open.
drop table if exists public.vibebuild_content_reports;
