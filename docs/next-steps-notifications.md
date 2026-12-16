# Notifications that suggest next steps for an existing app

People who finished an app get a short notice with ideas for what to add next. They can switch it off for the whole account or for one app. Built with sending OFF: nothing is sent until every gate below is opened by hand.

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

## Switching it on (nothing below has been done)
1. Owner approves the wording below. `node scripts/next-step-notify.mjs --wording` prints the fingerprint; the sender refuses to run unless `NEXT_STEPS_WORDING_OK` equals it, so editing a word needs a new approval.
2. Apply the migration to the production database, then deploy the API (the switches and the stop links work from then on; with `NEXT_STEPS_TOKEN_SECRET` set on the API).
3. Set `NEXT_STEPS_TOKEN_SECRET` (random, 32+ characters) on the API and in the job's environment (the same value).
4. Owner provides the postal address for the footer: `NEXT_STEPS_POSTAL_ADDRESS`. Privacy page sentence published.
5. Job environment on the machine that runs it: `SUPABASE_URL`, the service key (`SUPABASE_SERVICE_ROLE_KEY`), `RESEND_API_KEY` (email), `FCM_SERVICE_ACCOUNT_JSON` (Android push), `SUPPRESSION_SUPABASE_URL` + `SUPPRESSION_SUPABASE_SERVICE_KEY` (the project holding `outreach_suppressions`) or `--suppression-hashes`, `NEXT_STEPS_NOTIFY_ENABLED=true`, `NEXT_STEPS_WORDING_OK`, `NEXT_STEPS_POSTAL_ADDRESS`, `NEXT_STEPS_TOKEN_SECRET`. State folder `~/.vibebuild-nextsteps-notify` (`NEXT_STEPS_NOTIFY_DIR`): create a file named `STOP`, `STOPPED`, `PAUSE` or `OFF` in it to stop at once (also checked before every single send).
6. First real run by hand: `node scripts/next-step-notify.mjs --send --limit 10`, show the owner the 10, then widen. `backend/scripts/launchd.next-step-notify.example.plist` is a template; it is not installed.
7. Switch off: create the `STOP` file, or unset `NEXT_STEPS_NOTIFY_ENABLED`. The in-app ideas follow the existing `NEXT_STEPS_ENABLED` switch and each person's own switches.

The job is written to run on the Mac mini like the other jobs (own environment file, stop files, a local sends ledger with hashes only). The earlier outreach plan preferred keeping the service key and the push key off the mini and sending from the API; the job needs both on whichever machine runs it. The same script can run as a one-off Fly machine instead.

## Wording (push and email: DRAFT, not approved; app and website switches: approved 2026-12-14)
The owner approved the two switches on the website with their current wording on 2026-12-14. That covers the "App screens" text below only. It does not approve the push or email text and does not switch sending on.

Everything a person reads is below. Plain words, no vendor names, no promise about earnings, store approval or results. Android writes its notice in the person's language from its own strings (the push carries only ids); the English text is what iPhone and email show.

Push (Android shows the matching app strings; iPhone shows this):
- Title: `Ideas for your app`
- Body: `3 ideas for what to add next. Tap to see them.` (1 idea: `1 idea for what to add next. Tap to see it.`)
- Android buttons: `Stop for this app`, `Stop all`

Email:
- Subject: `Ideas for what to add to your app`
- Text: `Here are 3 things you could add to your VibeBuild app next:` then the 3 idea labels (for example `Add a dark mode`), then `Tap an idea in the app and VibeBuild will make the change for you.` then the button `Open your app`.
- Footer: `You get this because you made an app on VibeBuild.` / `Stop these for this app` / `Unsubscribe from all of them` / the postal address.
- The footer follows the approved outreach footer; "Stop these for this app" and the link layout are new.

App screens (all supported languages, machine translated, no native review):
- Settings: `Suggestion notifications` / `Get ideas for what to add to your apps. You can turn this off at any time.`
- App menu: `Suggestions for this app` (on or off)
- The same switch also hides the ideas under a finished build.

Differences from the approved outreach email (`approval-record.md`, 2026-12-07): ideas are the closed list of 25 (English labels in the email), not model-written text in the creator's language; one button; the link is `https://vibebuild.cc/project/{id}?utm_source=nextstep&utm_medium=email&chips=1&ns={token}`.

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

Gates for a real send of the summary: the shared ones (`--send`, no stop file, `NEXT_STEPS_TOKEN_SECRET`, `NEXT_STEPS_POSTAL_ADDRESS`, a suppression list) plus `WEEKLY_VISITORS_ENABLED=true`, `WEEKLY_VISITORS_WORDING_OK` equal to `node scripts/next-step-notify.mjs --visitors-wording`, and migration `20261217000000_notification_kind.sql` applied (adds `next_step_notifications.kind`, default `next_step`, check `next_step|weekly_visitors`, index on kind and time). With those closed the job behaves exactly as before for next-step notices; with the next-step gates closed and these open, only summaries go out. The next-step wording fingerprint is unchanged (a test pins it).

Wording (English only, like the next-step email; DRAFT, needs the owner's approval):
- Subject: `Your apps had 7 visits this week` (1: `Your app had 1 visit this week`)
- Text: `People opened your VibeBuild apps 7 times in the last 7 days.` / `That is 4 more than the week before.` (or `... fewer than ...`, `That is the same as the week before.`) / `- Quiz: 5 visits` per app / `Sharing the link again is the quickest way to get more visitors.` / button `See your app`
- Footer: `You get this because you published an app on VibeBuild.` / `Unsubscribe from all of them` / the postal address.
- Android push (only with the min version set): title `Your apps had 7 visits this week`, body `Tap to see which app people opened.`
- Event: `weekly_visitors_notification_sent` (channel, visit count).

## Not covered
- Ideas shown inside the app are not tied to an app in `app_events` (no project id is stored), so "skip ideas already shown" covers ideas sent in notifications only.
- Unsubscribing here turns the account switch off. It does not add the address to the shared `outreach_suppressions` list used by the promo mail; the job reads that list but does not write it.
- Email is English only. People with a project whose prompt is in another language still get English labels.
- iPhone: no client change in this repo; a push opens the app on the project (existing handling) but not with the ideas showing.
