-- "Ask, then build" (backend/lib/askFlow.js): the question VibeBuild asked before building, its options and the person's answers.
-- A project that is waiting for an answer has status 'question'. Additive and nullable. Apply BEFORE setting ASK_THEN_BUILD_ENABLED=true;
-- with the flag off the API never writes it. Rollback: backend/supabase/rollback/20261203000000_projects_build_question.down.sql
alter table projects add column if not exists build_question jsonb;
