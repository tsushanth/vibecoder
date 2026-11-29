-- One-way return emails: who must not be written to, and what was sent. Additive and idempotent. NOT applied by this change.
-- The Replitor project is shared with another product; these tables and the function are VibeBuild-specific.
-- Server side only (service role bypasses row level security; no policies means no access for anon or authenticated).
-- Rollback: backend/supabase/rollback/20261129000000_return_mail.down.sql

-- People who must not get these emails again: unsubscribed (the signed link), bounced or complained (mail provider report).
-- A row is keyed by the person AND by a hash of the address (sha256 of the lowercased address, never the address itself), and the
-- address hash is kept when the account is deleted, so someone who unsubscribed and signs up again with the same address stays suppressed.
create table if not exists public.return_mail_suppressions (
    id         bigserial   primary key,
    user_id    text,
    email_hash text,
    reason     text        not null check (reason in ('unsubscribed', 'bounced', 'complained')),
    created_at timestamptz not null default now(),
    check (user_id is not null or email_hash is not null)
);
create unique index if not exists return_mail_suppressions_user on public.return_mail_suppressions (user_id) where user_id is not null;
create unique index if not exists return_mail_suppressions_hash on public.return_mail_suppressions (email_hash) where email_hash is not null;

-- One row per email claimed for sending. The unique key (person, campaign) stops a second send of the same email. pending = claimed,
-- sent = accepted by the provider, failed = retryable for 20 hours (the provider remembers an idempotency key for 24), skipped =
-- refused by the provider for this message or address (final). project_id and visits are fixed at the first claim so a retry renders
-- exactly the same message.
create table if not exists public.return_mail_sends (
    id          bigserial   primary key,
    user_id     text        not null,
    campaign    text        not null check (campaign in ('lapsed_visits', 'lapsed_edit')),
    status      text        not null check (status in ('pending', 'sent', 'failed', 'skipped')),
    provider_id text,
    project_id  uuid,
    visits      integer,
    created_at  timestamptz not null default now(),
    sent_at     timestamptz,
    unique (user_id, campaign)
);
create index if not exists return_mail_sends_user_created on public.return_mail_sends (user_id, created_at desc);

alter table public.return_mail_suppressions enable row level security;
alter table public.return_mail_sends enable row level security;
revoke all on table public.return_mail_suppressions from anon, authenticated;
revoke all on table public.return_mail_sends from anon, authenticated;
revoke all on sequence public.return_mail_suppressions_id_seq from anon, authenticated;
revoke all on sequence public.return_mail_sends_id_seq from anon, authenticated;

-- The one place a send is decided. Everything happens under a per-person lock, so two runs (or two campaigns) cannot both pass the
-- frequency cap, and only one run can take a failed email back. Returns:
--   claimed        the caller may send now (project_id and visits are the stored values, claimed_at is fixed for the row)
--   suppressed     the person or the address is on the suppression list
--   already_sent   this campaign already has a row (pending, sent, skipped, or failed more than 20 hours ago)
--   frequency_cap  p_cap_count emails already claimed or sent in the last p_cap_days days
create or replace function public.vibebuild_claim_return_mail(
    p_user text, p_campaign text, p_email_hash text, p_project uuid, p_visits integer, p_cap_days integer, p_cap_count integer)
returns table (result text, claimed_at timestamptz, project_id uuid, visits integer)
language plpgsql
set search_path = public, pg_temp
as $$
declare
    r public.return_mail_sends%rowtype;
    n integer;
begin
    perform pg_advisory_xact_lock(hashtext('vb-return-mail:' || p_user));
    if exists (select 1 from public.return_mail_suppressions s
                where s.user_id = p_user or (p_email_hash is not null and s.email_hash = p_email_hash)) then
        return query select 'suppressed'::text, null::timestamptz, null::uuid, null::integer;
        return;
    end if;
    select * into r from public.return_mail_sends x where x.user_id = p_user and x.campaign = p_campaign;
    if found then
        if r.status = 'failed' and r.created_at > now() - interval '20 hours' then
            update public.return_mail_sends set status = 'pending' where id = r.id and status = 'failed';
            return query select 'claimed'::text, r.created_at, r.project_id, r.visits;
            return;
        end if;
        return query select 'already_sent'::text, null::timestamptz, null::uuid, null::integer;
        return;
    end if;
    select count(*) into n from public.return_mail_sends x
     where x.user_id = p_user and x.status in ('pending', 'sent') and x.created_at >= now() - make_interval(days => p_cap_days);
    if n >= p_cap_count then
        return query select 'frequency_cap'::text, null::timestamptz, null::uuid, null::integer;
        return;
    end if;
    insert into public.return_mail_sends (user_id, campaign, status, project_id, visits)
    values (p_user, p_campaign, 'pending', p_project, p_visits)
    returning created_at into claimed_at;
    return query select 'claimed'::text, claimed_at, p_project, p_visits;
end;
$$;
revoke all on function public.vibebuild_claim_return_mail(text, text, text, uuid, integer, integer, integer) from public, anon, authenticated;
grant execute on function public.vibebuild_claim_return_mail(text, text, text, uuid, integer, integer, integer) to service_role;
