-- Undo 20261217000000_notification_kind.sql. Weekly summary rows are deleted first so they are not mistaken for next-step notices.
delete from next_step_notifications where kind = 'weekly_visitors';
drop index if exists next_step_notifications_kind_created_idx;
alter table next_step_notifications drop constraint if exists next_step_notifications_kind_check;
alter table next_step_notifications drop column if exists kind;
