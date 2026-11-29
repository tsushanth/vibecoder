-- Reverses 20261129000000_return_mail.sql. Switch RETURN_MAIL_MODE to off (or unset it) first. Dropping the tables loses the
-- suppression list: do not run this after any email has been sent, or people who unsubscribed could be written to again. If the
-- feature must go, rename the tables instead (alter table ... rename to ..._archive) and keep the suppression list.
drop function if exists public.vibebuild_claim_return_mail(text, text, text[], uuid, integer, integer, integer);
drop table if exists public.return_mail_sends;
drop table if exists public.return_mail_suppressions;
