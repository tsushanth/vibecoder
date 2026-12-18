-- Marks existing accounts that are on public.vibebuild_internal_accounts as internal. NOT run by the migration; run it by hand
-- AFTER reading the preview (20261128_growth_internal_preview.sql) and agreeing with the list it prints. Idempotent: it only ever
-- sets the flag to true, so it can be run again whenever the list changes.
-- Undo: update public.users set is_internal = false where is_internal;   (before any other source sets the flag)
--
-- Matching is the same as the API's (backend/lib/internalAccounts.js, and a test runs both on the same data):
--   user_id         exact id
--   email           exact address, any case
--   email_domain    the part after the @; a leading @ in the stored value is ignored
--   email_contains  substring of the address; values under 6 characters are ignored (they would flag real people)
-- Email lives in auth.users (Supabase Auth) for real accounts and on public.users.email for rows the API wrote itself; both are checked.
--
-- This changes users.is_internal only. Events already written keep the props they had (an old event has no `internal` prop, or a
-- false one); history is read through the users join (the vb_growth_* views do), never through props->>'internal'.
with allow as (
    select kind, lower(regexp_replace(value, '^@', '')) as v, value as raw
      from public.vibebuild_internal_accounts
     where kind <> 'email_contains' or length(regexp_replace(value, '^@', '')) >= 6
),
mail as (
    select u.user_id, lower(coalesce(a.email, u.email, '')) as email
      from public.users u
      left join auth.users a on a.id::text = u.user_id
     where not u.is_internal
)
update public.users u
   set is_internal = true
  from mail m
 where u.user_id = m.user_id
   and (
        exists (select 1 from allow x where x.kind = 'user_id' and x.raw = u.user_id)
     or (m.email <> '' and (
            exists (select 1 from allow x where x.kind = 'email' and x.v = m.email)
         or exists (select 1 from allow x where x.kind = 'email_domain' and position('@' in m.email) > 0 and x.v = substring(m.email from '[^@]*$'))
         or exists (select 1 from allow x where x.kind = 'email_contains' and position(x.v in m.email) > 0)))
   );
