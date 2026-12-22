-- 2026-12-22: rows left by two deleted accounts (both internal test accounts; their logins were gone, the rows were not).
-- Watcher check vb_deletion_orphans. 2 users rows, 2 projects (their deployments already status 'deleted'), 2 deployments,
-- 24 app_events, 5 subscription_usage, 1 next_step_notifications.
--
-- 1. BACKUP (run first, done 2026-12-22): copies in schema `backup` (not exposed to the API; usage revoked from anon/authenticated):
--    backup.vb_orphans_20261222_{ids,users,projects,deployments,app_events,subscription_usage,next_step_notifications}
-- 2. CLEAN: the same purge the new auth.users trigger runs (migration 20261222120000_account_row_purge.sql):
--      select public.vibebuild_purge_account_rows(user_id) from backup.vb_orphans_20261222_ids;
--    (also queues app-<project id> in vibebuild_repo_deletions; the API sweep deletes a queued repo only once its project row is gone)
-- 3. ROLLBACK (puts every row back, in foreign-key order):
begin;
insert into public.users select * from backup.vb_orphans_20261222_users on conflict do nothing;
insert into public.projects select * from backup.vb_orphans_20261222_projects on conflict do nothing;
insert into public.deployments select * from backup.vb_orphans_20261222_deployments on conflict do nothing;
insert into public.app_events overriding system value select * from backup.vb_orphans_20261222_app_events on conflict do nothing;
insert into public.subscription_usage select * from backup.vb_orphans_20261222_subscription_usage on conflict do nothing;
insert into public.next_step_notifications select * from backup.vb_orphans_20261222_next_step_notifications on conflict do nothing;
delete from public.vibebuild_repo_deletions where project_id in (select id::text from backup.vb_orphans_20261222_projects) and attempts = 0;
commit;
-- (A repo the sweep already deleted cannot be restored; the 2026-10-06 test project had one repo, app-8a38de22-....)
-- Drop the backup after 2027-01-22 if nothing needed it: drop table backup.vb_orphans_20261222_* (7 tables).
