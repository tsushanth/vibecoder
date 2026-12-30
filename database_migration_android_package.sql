-- 2026-12-30: saved Google Play package name for the AAB export (backend/lib/aabExport.js).
-- Additive only. Undo: alter table public.projects drop column if exists android_package;
alter table public.projects add column if not exists android_package text;
notify pgrst, 'reload schema';
