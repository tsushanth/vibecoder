-- PROPOSED, NOT APPLIED. Review, then apply by hand in the Supabase project the API uses BEFORE setting PROJECT_COLLAB=on.
--
-- Why: project collaboration (docs/design/collaboration.md). Editors and viewers of a project, invited by email. The OWNER is never a row
-- here: it is always projects.creator_id, so no row can be edited, forged or deleted to take or remove ownership.
-- Additive and idempotent; new objects only (the project is shared with other apps: nothing existing is touched).
--
-- Without this migration: PROJECT_COLLAB stays off (the default) and nothing changes. With the flag on and no tables, every collaboration
-- route answers 503 and every non-owner request is refused (fail closed).
--
-- Rows are kept after a revoke, removal or acceptance: they are the record the daily invitation caps count, and the audit trail's subject.
-- Access: service role only (RLS on, every privilege removed from anon / authenticated / PUBLIC).
-- ROLLBACK: backend/supabase/rollback/20261129000000_project_collaboration.down.sql

begin;

create table if not exists public.vibebuild_project_members (
    id            uuid primary key default gen_random_uuid(),
    project_id    uuid not null references public.projects(id) on delete cascade,
    user_id       varchar(128) references public.users(user_id) on delete cascade,  -- null until the invitation is accepted
    invited_email text not null check (invited_email = lower(invited_email) and length(invited_email) <= 254),
    role          text not null check (role in ('editor', 'viewer')),               -- never 'owner'
    status        text not null check (status in ('pending', 'active', 'revoked', 'removed')),
    invited_by    varchar(128) not null references public.users(user_id) on delete cascade,
    token_hash    text,                      -- sha256 of the invitation's nonce; cleared on accept and on revoke
    expires_at    timestamptz,
    accepted_at   timestamptz,
    created_at    timestamptz not null default now(),
    check (status <> 'active'  or user_id is not null),
    check (status <> 'pending' or (token_hash is not null and expires_at is not null))
);

-- One live invitation per address per project, and one active seat per person per project (these also settle accept races).
create unique index if not exists vibebuild_project_members_pending_email
    on public.vibebuild_project_members (project_id, invited_email) where status = 'pending';
create unique index if not exists vibebuild_project_members_active_user
    on public.vibebuild_project_members (project_id, user_id) where status = 'active';
create unique index if not exists vibebuild_project_members_active_email
    on public.vibebuild_project_members (project_id, invited_email) where status = 'active';
create index if not exists vibebuild_project_members_user on public.vibebuild_project_members (user_id) where status = 'active';
create index if not exists vibebuild_project_members_inviter_day on public.vibebuild_project_members (invited_by, created_at);
create index if not exists vibebuild_project_members_email_day on public.vibebuild_project_members (invited_email, created_at);

-- Append-only audit trail. No foreign keys on purpose: it must outlive a deleted project or account. Stores no email address and no token
-- (subject is a user id or a short digest of the address).
create table if not exists public.vibebuild_project_member_events (
    id         bigint generated always as identity primary key,
    project_id uuid not null,
    actor_id   varchar(128) not null,
    event      text not null check (event in ('invited', 'revoked', 'accepted', 'role_changed', 'removed', 'left', 'member_action')),
    subject    text,
    detail     jsonb not null default '{}'::jsonb,
    created_at timestamptz not null default now()
);
create index if not exists vibebuild_project_member_events_project on public.vibebuild_project_member_events (project_id, created_at desc);

alter table public.vibebuild_project_members enable row level security;
alter table public.vibebuild_project_member_events enable row level security;
revoke all on table public.vibebuild_project_members from anon, authenticated, public;
revoke all on table public.vibebuild_project_member_events from anon, authenticated, public;

commit;

-- Verify afterwards (no rows expected):
--   select grantee, table_name, privilege_type from information_schema.role_table_grants
--    where table_schema = 'public' and table_name in ('vibebuild_project_members','vibebuild_project_member_events') and grantee in ('anon','authenticated','PUBLIC');
