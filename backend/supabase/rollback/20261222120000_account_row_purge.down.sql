drop trigger if exists vibebuild_purge_on_auth_user_delete on auth.users;
drop function if exists public.vibebuild_on_auth_user_deleted();
drop function if exists public.vibebuild_purge_account_rows(text);
