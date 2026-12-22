-- Project knowledge (backend/lib/projectKnowledge.js): the maker's standing instructions for one app, sent to the worker with every
-- change. Plain text, at most 1500 characters (checked by the API). Written only by the API (service role) for the verified owner.
-- Additive and nullable; the API reads it fail-soft (no column = no instructions).
-- Rollback: backend/supabase/rollback/20261222000000_projects_knowledge.down.sql
alter table projects add column if not exists knowledge text;
