-- The slice of the Supabase schema the growth migrations touch, for a throwaway Postgres. Not the real schema: only the columns the
-- migrations, views and backfill read. Recreated before each run.
drop schema if exists public cascade;
drop schema if exists auth cascade;
create schema public;
create schema auth;
do $$ begin
    if not exists (select 1 from pg_roles where rolname = 'anon') then create role anon nologin; end if;
    if not exists (select 1 from pg_roles where rolname = 'authenticated') then create role authenticated nologin; end if;
    if not exists (select 1 from pg_roles where rolname = 'service_role') then create role service_role nologin; end if;
end $$;
create extension if not exists pgcrypto;
grant usage on schema public to anon, authenticated, service_role;
-- Supabase grants new public tables and views to the browser roles by default; reproduce that so a missing revoke is caught.
alter default privileges in schema public grant all on tables to anon, authenticated, service_role;

create table auth.users (id uuid primary key, email text);
create table public.users (
    user_id text primary key, email text, created_at timestamptz not null default now(), platform text
);
create table public.projects (
    id uuid primary key default gen_random_uuid(),
    creator_id text references public.users(user_id) on delete cascade,
    created_at timestamptz not null default now(),
    status text default 'ready', source_channel text, initial_prompt text
);
create table public.app_events (
    id uuid primary key default gen_random_uuid(), user_id text, anon_id text, event text not null,
    props jsonb not null default '{}'::jsonb, created_at timestamptz not null default now()
);
