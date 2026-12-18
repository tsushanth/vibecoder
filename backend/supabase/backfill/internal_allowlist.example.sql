-- TEMPLATE. Copy to a private file, replace the placeholder values, run it once in the Supabase SQL editor, and do not commit the copy.
-- The live API and backfill/20261128_growth_internal_backfill.sql both read this table (run the preview file first and read it).
-- Prefer the exact kinds. email_contains matches anywhere in an address and needs at least 6 characters.
-- Placeholders only: nothing below is a real address.
insert into public.vibebuild_internal_accounts (kind, value, note) values
    ('email',          'staff.one@example.com',     'staff account'),
    ('email_domain',   'example-company.test',      'staff domain'),
    ('email_contains', 'ci-account-marker',         'automated test accounts that share one marker'),
    ('user_id',        'tg_000000000',              'staff Telegram chat')
on conflict (kind, value) do nothing;
