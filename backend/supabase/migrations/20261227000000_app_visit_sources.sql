-- Share sources for visits to published apps (2026-12-27). Additive and idempotent.
-- Links the VibeBuild app shares carry ?vb_src=<source>; the deploy server (deploy-server/visits.js) adds one here for each COUNTED
-- visit (same exclusions as vibebuild_app_visits) that came with a source on the closed list below. One number per app, source and
-- UTC day: nothing about the visitor or the link is stored.
-- Rollback: backend/supabase/rollback/20261227000000_app_visit_sources.down.sql

create table if not exists public.vibebuild_app_visit_sources (
    project_id uuid    not null references public.projects(id) on delete cascade,
    day        date    not null,
    source     text    not null check (source in ('share', 'qr', 'whatsapp', 'telegram', 'copy')),
    visits     integer not null default 0 check (visits >= 0),
    primary key (project_id, day, source)
);
-- Server-side only (service role bypasses RLS). No policies = no access for anon/authenticated.
alter table public.vibebuild_app_visit_sources enable row level security;
revoke all on table public.vibebuild_app_visit_sources from anon, authenticated;

-- Adds one visit from this source to the published app at this subdomain. False when no active deployment has that name.
create or replace function public.vibebuild_record_app_visit_source(p_subdomain text, p_source text)
returns boolean
language plpgsql
set search_path = public, pg_temp
as $$
begin
    insert into public.vibebuild_app_visit_sources as v (project_id, day, source, visits)
    select d.project_id, (now() at time zone 'utc')::date, p_source, 1
      from public.deployments d
     where d.subdomain = p_subdomain and d.status = 'active' and d.project_id is not null
     limit 1
    on conflict (project_id, day, source) do update set visits = v.visits + 1;
    return found;
end;
$$;

revoke all on function public.vibebuild_record_app_visit_source(text, text) from public, anon, authenticated;
grant execute on function public.vibebuild_record_app_visit_source(text, text) to service_role;
