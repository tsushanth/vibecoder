-- What the creator is told about a finished build (data stays on this phone, no push, ...): [{ "code": "device", "text": "..." }].
-- Written best-effort by the backend from the worker's notes (lib/buildNotes.js). Additive and nullable; the backend works with or without it.
alter table projects add column if not exists build_notes jsonb;
