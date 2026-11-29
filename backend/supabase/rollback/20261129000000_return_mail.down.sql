-- Reverses 20261129000000_return_mail.sql. Switch RETURN_MAIL_MODE to off (or unset it) first. Dropping the tables loses the
-- suppression list: do not roll back after any email has been sent, or people who unsubscribed could be written to again.
drop table if exists public.return_mail_sends;
drop table if exists public.return_mail_suppressions;
