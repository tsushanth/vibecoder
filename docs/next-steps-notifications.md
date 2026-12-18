# Notifications that suggest next steps for an existing app

People who finished an app get a short notice with ideas for what to add next. They can switch it off for the whole account or for one app. Sending starts 2026-12-17 17:00 UTC (see Live setup).

## What a person sees
- A push on their phone (Android, iPhone) or, for people without a usable push, an email. At most 1 per person per 7 days and 1 per app per 14 days.
- It says what it is, opens the app with the ideas showing (the same chips as after a build), and offers "Stop these for this app" and "Unsubscribe from all of them". The email has one-click unsubscribe (a signed link, no login, also in the mail program's own unsubscribe button).
- Settings has one switch for all suggestion notifications. Each app's menu has one switch for that app. Either switch off also hides the ideas inside the app.
- After 3 notifications in a row for an app that nobody opened, that app gets no more.

## Rules (defaults agreed with the owner 2026-12-07; all in `backend/scripts/lib/nextStepNotify/policy.mjs`)
| Rule | Default |
|---|---|
| Per person | 1 per 7 days |
| Per app | 1 per 14 days |
| App is eligible | finished a build (`updated_at`) in the last 90 days, status ready, switch on |
| Person is eligible | account switch on, not active in the last 24 hours (app open, login, build or change), a usable way to reach them |
| Ideas | up to 3 from the worker's closed list (`worker/lib/nextsteps.js`), none already sent for that app, none the app already has. No model call. |
| Stop | 3 in a row not opened: that app stops |
| Channel | push first; email for people without a usable push |
| Android push counts as usable only when | the app reports notifications allowed AND runs a version that knows this notice (`--push-min-version` / `NEXT_STEPS_PUSH_MIN_VERSION`; unset = no Android push at all) |
| iPhone push | a stored APNs token (none exist today) |
| Email addresses never used | placeholders (`@example`), Apple private relay, test accounts, anyone on the suppression list |
| When | within 2 hours (either side) of the UTC hour the person usually creates projects, so never in the middle of their night |
| Volume | 20 per run, 40 per UTC day, all people, push and email together |

## Parts
- `backend/supabase/migrations/20261208000000_next_step_notifications.sql` (+ rollback): `users.suggestion_notifications_enabled`, `projects.suggestions_enabled` (both default true), table `next_step_notifications` (the send log: ids, closed idea ids, channel, status, dedupe key, opened time. No address, token or text). NOT applied anywhere by this change.
- API `backend/routes/suggestions.routes.js`: `GET/PUT /api/suggestions/settings`, `GET/PUT /api/suggestions/projects/:id`, `GET|POST /api/suggestions/unsubscribe?t=` and `/stop-project?t=` (signed, no login), `POST /api/suggestions/opened {t}`. Tokens: `backend/lib/nextStepToken.js` (HMAC, expiry, scope; secret `NEXT_STEPS_TOKEN_SECRET`, at least 32 characters, no default).
- In the build and change routes: when the account or the app switch is off, the worker is not asked for ideas and none are relayed or returned by the progress poll. If the columns do not exist yet or the database cannot be read, ideas behave as before this feature.
- Events (`app_events`, no words): `next_step_notification_sent`, `next_step_notification_opened`, `next_step_switch`.
- Job `backend/scripts/next-step-notify.mjs` (+ `backend/scripts/lib/nextStepNotify/`): dry run by default. It reads the stored files of each candidate app from `projects.bundle` (357 of 359 recently finished apps have one), so the build server is not touched.

## Running it (dry run, safe anywhere with a read-only key)
```bash
cd backend
# with SUPABASE_URL and the service key (SUPABASE_SERVICE_ROLE_KEY) in the environment; a read-only key is enough for a dry run
node scripts/next-step-notify.mjs --simulate-days 7 --any-hour --suppression-hashes /path/to/hashes.txt
```
Prints counts by channel, why people were skipped, one line per would-send (8-character salted hashes of the person and the app, closed idea ids). Never prints an address, token, id or app text.

- Clients (separate PRs): web #339, Android #340. Android handles the data-only push `next_step_suggest` (fields `projectId`, `ideas`, `t`, `ts`, `ta`), writes the notice in the app language, offers "Stop for this app" / "Stop all" buttons that POST the `ts` / `ta` tokens to the stop endpoints with `via=push`, and on a tap asks `/opened` with `t` to show the ideas as chips. Set `NEXT_STEPS_PUSH_MIN_VERSION` to the first Android version that includes it, otherwise an older app drops the message silently and the person gets nothing.

## Live setup (owner answer 88, 2026-12-16)
- **Where it runs:** inside `vibecoder-api`, on the API's own clock like the other sweeps (`lib/nextStepNotifySweep.js`, started from `server.js`): once an hour at minute 17 UTC (`NEXT_STEPS_NOTIFY_MINUTE`). Each run is `scripts/next-step-notify.mjs --auto`: a real send only when every gate is open, otherwise a dry run that logs one line of counts (`[next-step-notify] dry run (...)`). The idea list is vendored as `backend/lib/vendor/nextsteps.js` (the API image has no `worker/`), kept byte-identical to `worker/lib/nextsteps.js` by `test/unit/vendorDrift.test.mjs`.
- **Start time:** `NEXT_STEPS_NOTIFY_ENABLED` is `true` (send now), an ISO time (send from then on; set to `2026-12-17T17:00:00Z`, 9am PT), `dry` (hourly dry runs only), or `off`/unset (the sweep does not start).
- **Stop with one command:** `flyctl secrets set NEXT_STEPS_NOTIFY_ENABLED=off -a vibecoder-api` (the machine restarts; nothing more is sent). Stop links and in-app switches keep working.
- **Wording:** approved 2026-12-16. `APPROVED_WORDING_HASH` in `wording.mjs` is the fingerprint of the approved English; a test fails and the send refuses if a word changes without a new approval. `NEXT_STEPS_WORDING_OK`, if set, overrides it.
- **Languages:** every notice is in the person's app language (the newest `lang` the app reported; English otherwise), with the Android app's own strings for 74 languages (`scripts/lib/nextStepNotify/strings.json`, generated from `android/app/src/main/res` by `node scripts/gen-next-step-strings.mjs`; a test fails when it is out of date). No new machine translation.
- **Android push:** from app version 2.7.17 (`DEFAULT_PUSH_MIN_VERSION`; override with `NEXT_STEPS_PUSH_MIN_VERSION`, `none` = no Android push). 2.7.16 and older do not know the notice.
- **Email:** only when `RESEND_API_KEY` is set on the API (it is not, as of 2026-12-16), and then only with a suppression list loaded (`SUPPRESSION_SUPABASE_URL` + `SUPPRESSION_SUPABASE_SERVICE_KEY`). Without it, people reachable only by email are skipped as `email_off`. The footer address defaults to the company address every other VibeBuild email uses (`scripts/lib/unsubscribe.mjs`); `NEXT_STEPS_POSTAL_ADDRESS` overrides it.
- **Rules added 2026-12-16:** a person whose last 3 notifications (any app) were all ignored gets no more; nothing between 21:00 and 08:00 in the person's time zone when one is known (`props.tz` on an event; none is reported today, so the usual-building-hours window is what keeps sends in the daytime). At most one per person per 7 days (stricter than "at most one a day").
- **Secrets on `vibecoder-api`:** `NEXT_STEPS_TOKEN_SECRET` (random, staged 2026-12-16) and `NEXT_STEPS_NOTIFY_ENABLED` (`2026-12-17T17:00:00Z`, staged 2026-12-16).
- **Dry run by hand** (counts and hashes only): `node scripts/next-step-notify.mjs --any-hour --simulate-days 7 [--assume-email]`.

## Wording (approved 2026-12-16)
Shown in the person's app language from the app's own strings. The English:

Push (Android builds it from its strings; the push carries only ids):
- Title: `Ideas for your app`
- Body: `3 ideas for what to add next. Tap to see them.` (1 idea: `One idea for what to add next. Tap to see it.`)
- Buttons: `Stop for this app`, `Stop all`

Email:
- Subject: `Ideas for your app: {app name}` (the app's title, one line, no links, at most 40 characters; with no title just `Ideas for your app`)
- Body: the app name, then `3 ideas for what to add next. Tap to see them.`, the ideas as the app's own chip sentences (for example `Add a dark mode with a switch that remembers my choice`), then the button `Open`.
- Footer: `Occasional ideas for what to add to an app you made` / `Stop for this app` · `Stop all` / the postal address. One-click unsubscribe header as before.

App screens (unchanged, approved 2026-12-14): Settings `Suggestions for my apps`; app menu `Suggestions for this app`.

## Second message type: weekly visitor summary (DRAFT, sending off)
Added 2026-12-17 (`backend/scripts/lib/nextStepNotify/weeklyVisitors.mjs`). Same job, same log table, separate switch and separate approval, so it changes nothing about the next-step notices above.

| Rule | Default (`VISITORS_POLICY`) |
|---|---|
| Who | creators whose published apps had at least 1 visit in the last 7 UTC days (`vibebuild_app_visits`), counting only apps whose switch is on |
| Per person | 1 summary per 7 days (unique key `wv1:<person>:<ISO week>`) |
| Same day | never within 20 hours of any other notice from this job, in both directions (the next-step plan skips a person with a summary in the last 20 hours, reason `same_day`; in one run the next-step notice goes first and the summary waits). A summary does not use up the next-step 7-day cap |
| Switches | the account switch stops it; an app with its switch off is left out of the counts |
| Channel | email (one-click unsubscribe = the same signed "stop all" link). No iPhone push. Android push (a plain notification that opens the most visited app) only when `WEEKLY_VISITORS_PUSH_MIN_VERSION` is set; unset = email |
| When | within 2 hours of the person's usual building hour (`--any-hour` turns it off) |
| Volume | 20 per run, 40 per UTC day, counted separately from the next-step notices |

Content: total visits, the change against the 7 days before, and up to 3 apps (the creator's own titles) with their counts, most visited first. The button opens the most visited app with an `ns` open token, so opens are recorded in the same `opened_at` column.

Gates for a real send of the summary: the shared ones (`--send` or the API's hourly `--auto`, no stop file, `NEXT_STEPS_TOKEN_SECRET`, a suppression list while email is on; the footer address defaults to the company address) plus `WEEKLY_VISITORS_ENABLED=true`, `WEEKLY_VISITORS_WORDING_OK` equal to `node scripts/next-step-notify.mjs --visitors-wording`, and migration `20261217000000_notification_kind.sql` applied (adds `next_step_notifications.kind`, default `next_step`, check `next_step|weekly_visitors`, index on kind and time). With those closed the job behaves exactly as before for next-step notices; with the next-step gates closed and these open, only summaries go out. The next-step wording is pinned by `APPROVED_WORDING_HASH` (a test checks it).

Wording (English only, like the next-step email; DRAFT, needs the owner's approval):
- Subject: `Your apps had 7 visits this week` (1: `Your app had 1 visit this week`)
- Text: `People opened your VibeBuild apps 7 times in the last 7 days.` / `That is 4 more than the week before.` (or `... fewer than ...`, `That is the same as the week before.`) / `- Quiz: 5 visits` per app / `Sharing the link again is the quickest way to get more visitors.` / button `See your app`
- Footer: `You get this because you published an app on VibeBuild.` / `Unsubscribe from all of them` / the postal address.
- Android push (only with the min version set): title `Your apps had 7 visits this week`, body `Tap to see which app people opened.`
- Event: `weekly_visitors_notification_sent` (channel, visit count).

## Not covered
- Ideas shown inside the app are not tied to an app in `app_events` (no project id is stored), so "skip ideas already shown" covers ideas sent in notifications only.
- Unsubscribing here turns the account switch off. It does not add the address to the shared `outreach_suppressions` list used by the promo mail; the job reads that list but does not write it.
- The language is the app's UI language as last reported; people who never reported one get English.
- The Android notice does not name the app (2.7.17's strings have no place for it); the email does.
- iPhone: no client change in this repo; a push opens the app on the project (existing handling) but not with the ideas showing.
