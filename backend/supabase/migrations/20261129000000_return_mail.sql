-- One-way return emails: who must not be written to, and what was sent. Additive and idempotent. NOT applied by this change.
-- Shared project note: the Replitor database is shared with another product; these tables are VibeBuild-specific.
-- Server side only (service role bypasses row level security; no policies means no access for anon or authenticated).
-- Rollback: backend/supabase/rollback/20261129000000_return_mail.down.sql

-- One row per person who must not get these emails again: unsubscribed (the signed link), bounced or complained (mail provider report).
create table if not exists public.return_mail_suppressions (
    user_id    text        primary key,
    reason     text        not null check (reason in ('unsubscribed', 'bounced', 'complained')),
    created_at timestamptz not null default now()
);

-- One row per email claimed for sending. The unique key (person, campaign) is what stops a second send of the same email,
-- including from two runs at once. pending = claimed, sent = accepted by the provider, failed = retryable (a later run tries again),
-- skipped = refused by the provider for this message or address (final).
create table if not exists public.return_mail_sends (
    id          bigserial   primary key,
    user_id     text        not null,
    campaign    text        not null check (campaign in ('lapsed_visits', 'lapsed_edit')),
    status      text        not null check (status in ('pending', 'sent', 'failed', 'skipped')),
    provider_id text,
    created_at  timestamptz not null default now(),
    sent_at     timestamptz,
    unique (user_id, campaign)
);
create index if not exists return_mail_sends_user_created on public.return_mail_sends (user_id, created_at desc);

alter table public.return_mail_suppressions enable row level security;
alter table public.return_mail_sends enable row level security;
revoke all on table public.return_mail_suppressions from anon, authenticated;
revoke all on table public.return_mail_sends from anon, authenticated;
revoke all on sequence public.return_mail_sends_id_seq from anon, authenticated;
