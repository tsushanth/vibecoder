-- Reverses 20261217000200_apk_usage.sql. Roll the API back first (it fails soft without these objects, but would report it).
-- Dropping the tables loses the APK install, open and download counts.
drop function if exists public.vibebuild_app_apk_usage(uuid, text, integer);
drop function if exists public.vibebuild_record_apk_download(uuid);
drop function if exists public.vibebuild_record_apk_open(uuid, text);
drop table if exists public.vibebuild_app_installs;
drop table if exists public.vibebuild_app_apk_daily;
