-- Rollback of 20261216000000_chat_apps.sql. Turn SLACK_ENABLED and GCHAT_ENABLED off first (the apps then fall back to memory anyway).
drop table if exists public.chat_app_active;
drop table if exists public.chat_app_threads;
drop table if exists public.chat_identities;
