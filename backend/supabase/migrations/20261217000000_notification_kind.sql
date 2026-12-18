-- Message type for the notification job's log, so the weekly visitor summary can share next_step_notifications with the next-step notices.
-- Additive and idempotent. Existing rows (and every insert that does not name a kind) are next-step notices.
-- Until this is applied the job still runs: next-step notices behave as before and the weekly summary refuses to send (dry run only).
-- Rollback: backend/supabase/rollback/20261217000000_notification_kind.down.sql
alter table next_step_notifications add column if not exists kind text not null default 'next_step';
do $$ begin
    alter table next_step_notifications add constraint next_step_notifications_kind_check check (kind in ('next_step', 'weekly_visitors'));
exception when duplicate_object then null; end $$;
create index if not exists next_step_notifications_kind_created_idx on next_step_notifications (kind, created_at desc);
