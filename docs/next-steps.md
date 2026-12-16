# Next-step suggestions after a build or change

After a build or a change the app can show up to 3 ideas the person taps to ask for next ("Add a chart of my entries over time"), plus a one-line summary taken from the builder's own notes. Off by default.

## How it works
- Worker (`worker/lib/nextsteps.js`): no model call, no cost. The ideas come from a closed list of 25 (ids and sentences pinned in `worker/test/collab/nextsteps.test.mjs`), chosen by the kind of app (game, quiz, timer, budget, tracker, site, tool) and by what the files already have (an idea the app has, or the person just asked for, is skipped). Every idea is something the platform can build (browser apps; no payments, accounts, notifications, app stores or earnings). Any failure or a slow answer gives no suggestions; the build is never slowed or failed by them.
- API: relays `nextSteps` (max 3, each `{id, label, prompt}`, cleaned again) and `summary` next to `notes`: the new-build stream result, the progress poll (`?nextSteps=1`) and the change stream result. Only to a client that sent the capability `nextSteps`.
- API, chips written for each app (`backend/lib/tailoredNextSteps.js`, 2026-12-17): when the worker sends its ideas, the API asks a small model (claude-haiku-4-5 on the API's key, the same chain as `plan` and `suggest-ideas`) for up to 3 ideas that fit THIS app, from its request and up to 9,000 characters of its own files. They go in front (ids `tailored_a`..`tailored_c`, words in the language of the person's request), the worker's ideas fill the rest. Limits: at most one call per project per UTC day (row claimed before the call in `vibebuild_tailored_next_steps`, migration `20261217000100`), booked as an `ideas` call ($0.004) on the daily AI budget, a build waits at most `NEXT_STEPS_TAILORED_WAIT_MS` (default 1500 ms) and otherwise returns the worker's ideas while the answer is cached for the next change that day; the change just asked for is left out. Same exclusions as the closed list (prompt rules plus an English word filter: sign-in, accounts, payments, notifications, email, outside services, earnings, links, markdown). Any failure, no table, no key or a budget refusal gives the worker's ideas exactly as before. On by default once the migration is applied; `NEXT_STEPS_TAILORED=off` on `vibecoder-api` turns only this part off. Not used by the notification job (its Android push carries closed idea ids only).
- Clients show chips; a tap sends the text as a normal change request with `"via": "next_step_chip"` (same free-change and limit rules). Each client holds the sentence for each closed-list id in the person's language and falls back to the server's `label` / `prompt` (always the case for `tailored_*`).

## Switches (all must be on; off means the old behaviour exactly)
- API: Fly secret `NEXT_STEPS_ENABLED=true` on `vibecoder-api` (any other value is off). Rollback: `flyctl secrets set NEXT_STEPS_ENABLED=false -a vibecoder-api`.
- Worker (build server): `NEXT_STEPS_ENABLED=true` in the worker's environment file, then restart; `/health` shows `nextSteps: true`. The server's own `server.js` needs the patch for this feature (4 hunks, kept with the private notes) plus `lib/nextsteps.js`.

## Events (`app_events`, no words stored)
`next_steps_sent` (API: count, source, build_kind), `next_steps_shown` and `next_step_tapped` (clients, via `POST /api/events/next-step` actions `suggest_shown` / `suggest_tapped`: slot, idea, count), `next_steps_followup` (API: a change request within 10 minutes of the suggestions being handed out; `via` = `next_step_chip` or `typed`), and `tweak_submitted` with `via=next_step_chip`.

```sql
select count(*) filter (where event='next_steps_sent') sent,
       count(*) filter (where event='next_steps_shown') shown,
       count(*) filter (where event='next_step_tapped') tapped,
       count(*) filter (where event='next_steps_followup') followed_10min,
       count(*) filter (where event='next_steps_followup' and props->>'via'='next_step_chip') followed_by_chip
from app_events where created_at > now() - interval '7 days';
-- idea mix
select props->>'idea' idea, count(*) from app_events where event='next_step_tapped' and created_at > now() - interval '7 days' group by 1 order by 2 desc;
```
Compare, before and after the switch, the share of first builds followed by a change within a day (`docs/first-build-next-step.md`). The follow-up counter is in memory on one API machine: with two machines a few follow-ups are missed.
