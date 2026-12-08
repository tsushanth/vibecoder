-- Turn NEXT_STEPS_NOTIFY off and stop the job first. Drops the log (the record of what was sent) and both switches.
drop table if exists next_step_notifications;
alter table projects drop column if exists suggestions_enabled;
alter table users drop column if exists suggestion_notifications_enabled;
