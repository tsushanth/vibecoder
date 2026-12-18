-- Questions that don't stop the build (backend/lib/openQuestions): the questions a new app was built with a recommended default for,
-- and how each was answered: {v: 1, language, items: [{id, status: open|kept|changing|answered, at, answer?}], at}.
-- Written when the build finishes and when an answer comes in; the API reads it fail-soft (no column = no open questions).
-- Additive and nullable. Rollback: backend/supabase/rollback/20261218000210_projects_open_questions.down.sql
alter table projects add column if not exists open_questions jsonb;
