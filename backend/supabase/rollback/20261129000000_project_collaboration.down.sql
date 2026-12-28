-- Reverses 20261129000000_project_collaboration.sql. Set PROJECT_COLLAB off (or unset it) on the API FIRST: with the flag on, dropping
-- these tables makes every non-owner request refused (fail closed). Dropping them deletes every membership and the audit trail.
drop table if exists public.vibebuild_project_member_events;
drop table if exists public.vibebuild_project_members;
