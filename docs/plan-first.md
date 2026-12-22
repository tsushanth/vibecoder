# Plan first (Lovable plan mode, Replit Agent plan)

Added 2026-12-21 (Replit/Lovable parity item 2).

## New app

A long request (over 160 characters) or one with a picture shows a short outline first (`POST /api/projects/plan`, unchanged).
The person can now:

- **Build this**: one tap, as before. The outline reaches the builder (memory on the API machine, or the signed copy the web sends back).
- **Change the plan**: edit what the app is, change, remove or add features (at most 8), change the style, then **Build with my
  changes**. The client sends `approvedPlan` and `planEdited: true`; the API (`backend/lib/editedPlan.js`) checks the outline like the
  request itself (no pasted code, no web addresses, no keys, capped sizes) and refuses with 400 and a plain message otherwise.
  Event `plan_edited` (feature count only).
- **Skip the plan and build** while the outline is still being written (the "just build" path). Short requests still skip the plan.

All of this only reaches the builder while `PLAN_TO_BUILDER_ENABLED=true` (a Fly secret; on since before 2026-12-21).

## Big change

A typed change over 160 characters first asks `POST /api/projects/:id/change-plan` (`CHANGE_PLAN_ENABLED=true` in backend/fly.toml;
404 otherwise). Creator only, proved by their own token (strict); one Haiku call, booked as a `plan` in the cost guard. The person sees
the steps, can edit or remove any, then **Make this change** (the steps are appended to the change words under "Steps the maker approved
for this change:", so every check of `POST /:id/tweak` covers them and the 2000 character limit holds), **Skip the plan**, or
**Cancel** (the words go back in the box). Any refusal or failure makes the change directly. Event `change_plan_shown` (step count only).

Chips (next steps, ideas) never get a plan.

## Switches

| Switch | Where | Default |
|---|---|---|
| `PLAN_TO_BUILDER_ENABLED` | API secret | on |
| `CHANGE_PLAN_ENABLED` | API fly.toml | on |
| `ParityFlags.PLAN_EDIT` | Android | on only after the phone test |

Web has no switch of its own: it follows the API.

## Tests

`backend/test/unit/editedPlan.test.mjs`, `backend/test/unit/changePlan.test.mjs`, `backend/test/integration/collab-flow.test.mjs`
(edited plan, change plan), `web/src/lib/planEdit.test.mts`, Android `PlanFirstTest`.
