-- Autopilot: an idea dropped by a rule later found wrong does not hold the app's week (2026-12-28). Idempotent.
-- Such a row keeps status 'dropped' (free, never shown) and gets error_code 'dropped_false_positive'; its old error_code is
-- recorded in docs/DEPLOYED.md so it can be put back. The one-per-app-per-week rule now skips those rows, here and in lib/autopilot.js.
-- Rollback: backend/supabase/rollback/20261228200000_autopilot_false_positive_week.down.sql

create unique index if not exists vibebuild_autopilot_one_per_week_idx on public.vibebuild_autopilot_proposals (project_id, week)
    where error_code is distinct from 'dropped_false_positive';
alter table public.vibebuild_autopilot_proposals drop constraint if exists vibebuild_autopilot_proposals_project_id_week_key;
