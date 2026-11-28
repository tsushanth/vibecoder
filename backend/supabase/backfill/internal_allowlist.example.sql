-- TEMPLATE. Copy to a private file, replace the placeholder values, run it once in the Supabase SQL editor, and do not commit the copy.
-- The live API and backfill/20261128_growth_internal_backfill.sql both read this table.
-- Placeholders only: nothing below is a real address.
insert into public.vibebuild_internal_accounts (kind, value, note) values
    ('email',          'owner@example.com',        'owner account'),
    ('email_domain',   'example-company.test',     'staff domain'),
    ('email_contains', 'testlab',                  'device-lab test accounts'),
    ('user_id',        'tg_000000000',             'owner Telegram chat')
on conflict (kind, value) do nothing;
