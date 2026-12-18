-- Undo 20261218000000. Autopilot routes then answer 503 and the sweep does nothing. Versions already made stay as they are.
drop function if exists public.vibebuild_autopilot_metric(uuid, date, date);
drop table if exists public.vibebuild_autopilot_proposals;
drop table if exists public.vibebuild_autopilot_settings;
do $$ begin
    if to_regclass('public.next_step_notifications') is not null then
        delete from public.next_step_notifications where kind = 'autopilot';
        alter table public.next_step_notifications drop constraint if exists next_step_notifications_kind_check;
        alter table public.next_step_notifications add constraint next_step_notifications_kind_check check (kind in ('next_step', 'weekly_visitors'));
    end if;
end $$;
