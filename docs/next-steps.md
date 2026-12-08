# Next-step suggestions after a build or change

After a build or a change the app can show up to 3 ideas the person taps to ask for next ("Add a chart of my entries over time"), plus a one-line summary taken from the builder's own notes. Off by default.

## How it works
- Worker (`worker/lib/nextsteps.js`): no model call, no cost. The ideas come from a closed list of 25 (ids and sentences pinned in `worker/test/collab/nextsteps.test.mjs`), chosen by the kind of app (game, quiz, timer, budget, tracker, site, tool) and by what the files already have (an idea the app has, or the person just asked for, is skipped). Every idea is something the platform can build (browser apps; no payments, accounts, notifications, app stores or earnings). Any failure or a slow answer gives no suggestions; the build is never slowed or failed by them.
- API: relays `nextSteps` (max 3, each `{id, label, prompt}`, cleaned again) and `summary` next to `notes`: the new-build stream result, the progress poll (`?nextSteps=1`) and the change stream result. Only to a client that sent the capability `nextSteps`.
- Clients show chips; a tap sends the text as a normal change request with `"via": "next_step_chip"` (same free-change and limit rules). Each client holds the sentence for each id in the person's language and falls back to the server's English `label` / `prompt`.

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
