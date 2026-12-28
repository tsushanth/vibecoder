-- Rollback of 20261228200000_autopilot_false_positive_week.sql. Roll the API back first. Fails while an app has a
-- 'dropped_false_positive' row and another row in the same week: set that row's error_code back to its old rule first
-- (see docs/DEPLOYED.md) and move it to the week before, or delete it, then run this.
alter table public.vibebuild_autopilot_proposals add constraint vibebuild_autopilot_proposals_project_id_week_key unique (project_id, week);
drop index if exists public.vibebuild_autopilot_one_per_week_idx;
