-- What the build actually did, stored with the project (written by the backend only when BUILD_REPORT_ENABLED is on):
--   check_status  passed | failed | skipped : whether the headless browser check ran and what it found. 'skipped' means it could not run
--                 (see check_reason) and the app was delivered without that check.
--   check_reason  short code, e.g. no_browser_configured, browser_launch_failed, timeout, harness_error, app_errors
--   build_report  jsonb: { v, check, image, plan, requirements[] }; requirements hold the per-requirement pass / fail / unverified results.
-- Additive and nullable. The backend works with or without these columns: a failed write is logged once and ignored.
-- NOT applied by this change; apply it before turning BUILD_REPORT_ENABLED on.
alter table projects add column if not exists check_status text;
alter table projects add column if not exists check_reason text;
alter table projects add column if not exists build_report jsonb;
