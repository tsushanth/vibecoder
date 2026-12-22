-- Account deletion backstop. DELETE /api/auth/account removes the person's rows and outside data, then the login. A login removed by
-- any other path (Supabase dashboard, admin API, the iOS self-delete call) left every VibeBuild row behind: the watcher check
-- vb_deletion_orphans found such rows. This trigger removes the same rows whenever a login is deleted, whatever the path.
--
-- The row list is the one in backend/lib/accountRows.js plus the tables the route deletes by name; test/unit/accountRows.test.mjs
-- keeps them in step. Repos of the person's projects are queued in vibebuild_repo_deletions so the API's retry sweep removes them
-- (it only deletes a repo once its project row is gone). Deployed sites, screenshots and app keys are not reachable from SQL.
--
-- This database is shared with other apps. The trigger only touches VibeBuild tables, only rows keyed by the deleted login's id,
-- and never blocks the login's deletion: an error is raised as a WARNING (the watcher check still catches what is left).
-- Rollback: supabase/rollback/20261222120000_account_row_purge.down.sql

create or replace function public.vibebuild_purge_account_rows(p_user_id text)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
    projs uuid[];
    is_uuid boolean := p_user_id ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$';
    n integer;
    out jsonb := '{}'::jsonb;
begin
    if p_user_id is null or length(p_user_id) = 0 then
        return out;
    end if;
    select coalesce(array_agg(id), '{}') into projs from public.projects where creator_id = p_user_id;

    -- Repos first, while the project ids are known (app-<uuid>, same shape as lib/repoDeletionQueue.js).
    insert into public.vibebuild_repo_deletions (repo_name, project_id, queued_at, next_attempt_at)
    select 'app-' || p::text, p::text, now(), now() from unnest(projs) p
    on conflict (repo_name) do nothing;

    -- Project-level rows without ON DELETE CASCADE.
    update public.projects set parent_project_id = null where parent_project_id = any(projs) and creator_id is distinct from p_user_id;
    delete from public.coin_transactions where project_id = any(projs);
    delete from public.creator_earnings where project_id = any(projs);
    delete from public.project_feedback where project_id = any(projs);
    delete from public.custom_domains where deployment_id in (select id from public.deployments where project_id = any(projs));
    delete from public.deployments where project_id = any(projs);

    -- Person-level rows.
    delete from public.project_chats where user_id = p_user_id;
    delete from public.project_feedback where user_id = p_user_id;
    delete from public.push_tokens where user_id = p_user_id;
    delete from public.deployments where user_id = p_user_id;
    delete from public.custom_domains where user_id = p_user_id;
    delete from public.coin_transactions where user_id = p_user_id or creator_id = p_user_id;
    delete from public.creator_earnings where creator_id = p_user_id or spender_id = p_user_id;
    delete from public.payout_requests where creator_id = p_user_id;
    delete from public.stripe_accounts where user_id = p_user_id;
    delete from public.project_likes where user_id = p_user_id;
    delete from public.subscription_usage where user_id = p_user_id;
    delete from public.user_subscriptions where user_id = p_user_id;
    delete from public.next_step_notifications where user_id = p_user_id;
    delete from public.vibebuild_autopilot_proposals where user_id = p_user_id;
    delete from public.vibebuild_autopilot_settings where user_id = p_user_id;
    delete from public.chat_identities where user_id = p_user_id;
    delete from public.chat_app_active where user_id = p_user_id;
    delete from public.user_emails where user_id = p_user_id;
    if is_uuid then
        delete from public.offer_events where user_id = p_user_id::uuid;
        delete from public.offer_grants where user_id = p_user_id::uuid;
    end if;
    delete from public.user_coins where user_id = p_user_id;
    delete from public.app_events where user_id = p_user_id;
    delete from public.channel_events where user_id = p_user_id;

    delete from public.projects where creator_id = p_user_id;
    get diagnostics n = row_count; out := out || jsonb_build_object('projects', n);
    delete from public.users where user_id = p_user_id;
    get diagnostics n = row_count; out := out || jsonb_build_object('users', n);
    return out;
end;
$$;

revoke all on function public.vibebuild_purge_account_rows(text) from public, anon, authenticated;
grant execute on function public.vibebuild_purge_account_rows(text) to service_role;

create or replace function public.vibebuild_on_auth_user_deleted()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
    begin
        perform public.vibebuild_purge_account_rows(old.id::text);
    exception when others then
        raise warning 'vibebuild_purge_account_rows failed (%): %', sqlstate, sqlerrm;
    end;
    return old;
end;
$$;

revoke all on function public.vibebuild_on_auth_user_deleted() from public, anon, authenticated;

drop trigger if exists vibebuild_purge_on_auth_user_delete on auth.users;
create trigger vibebuild_purge_on_auth_user_delete
    after delete on auth.users
    for each row execute function public.vibebuild_on_auth_user_deleted();
