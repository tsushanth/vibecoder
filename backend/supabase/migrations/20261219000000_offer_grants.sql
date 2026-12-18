-- Win-back offer for Autopilot's Pro (backend/lib/winbackOffer.js). Additive. RLS on with no policies: only the service role reads or writes.
-- Same shape as ScribeAI's and MeetingMind's offer tables.
create table if not exists public.offer_grants (
    user_id uuid not null,
    offer_tag text not null,
    arm text not null check (arm in ('offer', 'holdout')),
    first_scored_at timestamptz not null default now(),
    first_shown_at timestamptz,
    last_shown_at timestamptz,
    shown_count integer not null default 0,
    accepted_at timestamptz,
    purchase_offer_id text,
    force_eligible boolean not null default false,
    created_at timestamptz not null default now(),
    updated_at timestamptz not null default now(),
    primary key (user_id, offer_tag)
);
create index if not exists offer_grants_shown_idx on public.offer_grants (offer_tag, arm, first_shown_at);

create table if not exists public.offer_events (
    id bigint generated always as identity primary key,
    user_id uuid not null,
    offer_tag text not null,
    arm text not null,
    event text not null,
    metadata jsonb not null default '{}'::jsonb check (jsonb_typeof(metadata) = 'object'),
    created_at timestamptz not null default now()
);
create index if not exists offer_events_user_idx on public.offer_events (user_id, offer_tag, created_at desc);

alter table public.offer_grants enable row level security;
alter table public.offer_events enable row level security;
revoke all on public.offer_grants from anon, authenticated;
revoke all on public.offer_events from anon, authenticated;
