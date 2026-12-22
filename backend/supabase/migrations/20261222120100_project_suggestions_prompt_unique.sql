-- One row per idea prompt, so API machines topping up the pool at the same time (lib/suggestionPool.js) cannot add duplicates.
-- The 6 existing rows have distinct prompts (checked 2026-12-22). Rollback: supabase/rollback/20261222120100_project_suggestions_prompt_unique.down.sql
create unique index if not exists project_suggestions_prompt_key on public.project_suggestions (prompt);
