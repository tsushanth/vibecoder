-- PREVIEW for 20261128_growth_internal_backfill.sql: lists every account the backfill WOULD flag, and why, without changing
-- anything. Read this list before running the backfill: a wrong allowlist row removes real people from every growth view.
-- It prints email addresses (private data): run it in the SQL editor, read it, do not paste it anywhere.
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
select m.user_id, m.email,
       (select string_agg(x.kind || ':' || x.v, ', ')
          from allow x
         where (x.kind = 'user_id' and x.raw = m.user_id)
            or (m.email <> '' and (
                   (x.kind = 'email' and x.v = m.email)
                or (x.kind = 'email_domain' and position('@' in m.email) > 0 and x.v = substring(m.email from '[^@]*$'))
                or (x.kind = 'email_contains' and position(x.v in m.email) > 0)))) as matched_by
  from mail m
 where exists (
        select 1 from allow x
         where (x.kind = 'user_id' and x.raw = m.user_id)
            or (m.email <> '' and (
                   (x.kind = 'email' and x.v = m.email)
                or (x.kind = 'email_domain' and position('@' in m.email) > 0 and x.v = substring(m.email from '[^@]*$'))
                or (x.kind = 'email_contains' and position(x.v in m.email) > 0))))
 order by m.email;

-- Allowlist rows the backfill and the API ignore (a too-short email_contains value):
select kind, value, note from public.vibebuild_internal_accounts
 where kind = 'email_contains' and length(regexp_replace(value, '^@', '')) < 6;
