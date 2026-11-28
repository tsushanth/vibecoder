-- Marks existing accounts that are on public.vibebuild_internal_accounts as internal. NOT run by the migration; run it by hand
-- after the allowlist table is filled, and again whenever the list changes. Idempotent: it only ever sets the flag to true.
-- Review first:  the same select with "update ... set" replaced by "select count(*)" shows how many rows would change.
-- Undo:          update public.users set is_internal = false where is_internal;   (before any other source sets the flag)
--
-- Email lives in auth.users (Supabase Auth) for real accounts and on public.users.email for rows the API wrote itself; both are checked.
with allow as (select kind, lower(value) as v, value as raw from public.vibebuild_internal_accounts),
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
         or exists (select 1 from allow x where x.kind = 'email_domain' and x.v = split_part(m.email, '@', 2))
         or exists (select 1 from allow x where x.kind = 'email_contains' and position(x.v in m.email) > 0)))
   );
