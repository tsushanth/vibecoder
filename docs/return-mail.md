# One-way return emails

Plumbing for a one-way update email to a creator, with a tracked link back to their app. **Nothing is sent by default and nothing
here runs on its own.** There is no reply path: the email never asks for an answer, and the response signal is passive behaviour
(a click, then a return).

## What exists

| piece | where |
|---|---|
| service (eligibility, caps, claim-then-send, dry run, bounce and complaint handling) | `backend/services/returnMail.js` |
| wording (a placeholder) and its fingerprint | `backend/lib/returnMailTemplate.js` |
| signed tokens: unsubscribe, tracked click, webhook signature | `backend/lib/returnMailToken.js` |
| public routes: unsubscribe, tracked link, provider webhook | `backend/routes/returnMail.routes.js` (mounted at `/api/return-mail`) |
| tables (migration written, **not applied**) | `backend/supabase/migrations/20261129000000_return_mail.sql`, rollback in `backend/supabase/rollback/` |
| preview and run tool | `backend/scripts/return-mail.mjs` |

## Switches (all unset by default)

| variable | meaning |
|---|---|
| `RETURN_MAIL_MODE` | `off` (default; anything else counts as off), `dry_run`, `send` |
| `RETURN_MAIL_SECRET` | 32+ characters, signs every link. Until it is set, the three routes answer as if they did not exist |
| `RETURN_MAIL_RESEND_API_KEY` | the mail provider key. With no key `send` does nothing |
| `RETURN_MAIL_FROM` | must be on the verified domain `send.vibebuild.cc` (default `VibeBuild <updates@send.vibebuild.cc>`); another domain is refused |
| `RETURN_MAIL_PUBLIC_BASE` | https base for the unsubscribe and click links. No default. In `send` mode it must be a `vibebuild.cc` host that reaches this API (not the Fly app domain), or the run is refused. Unsubscribe tokens never expire, so never rotate `RETURN_MAIL_SECRET` after the first send without adding a key id first |
| `RETURN_MAIL_HASH_KEY` | 32+ characters, dedicated: keys the hash of each suppressed address (HMAC-SHA256), so the suppression table does not hold guessable hashes of addresses. Required for `dry_run` and `send`. Not the link-signing secret, so rotating one does not break the other |
| `RETURN_MAIL_HASH_KEY_ID` | label stored with each hash (default `k1`; letters, digits, `_`, `-`) |
| `RETURN_MAIL_HASH_KEY_PREVIOUS`, `RETURN_MAIL_HASH_KEY_PREVIOUS_ID` | during a rotation: the old key, still checked when looking up addresses. Then run `rehashSuppressions()` (rows whose person still has an address move to the new key). Rows of deleted accounts cannot be rehashed, so keep the previous key while any remain |
| `RETURN_MAIL_CONFIRM_TIMEOUT_MS` | time allowed for the confirmed-address lookup (default 3000); a timeout means no email |
| `WEB_APP_URL` | where tracked links land: https on a `vibebuild.cc` host (default `https://vibebuild.cc`). Anything else is refused in `send` mode and never used for a redirect |
| `RETURN_MAIL_WEBHOOK_SECRET` | the provider's webhook signing secret (`whsec_...`); without it the webhook route does not exist |
| `RETURN_MAIL_APPROVED_FINGERPRINT` | the fingerprint of the approved wording (printed by `preview` and by every run) |
| `RETURN_MAIL_MAX_PER_RUN`, `RETURN_MAIL_CAP_DAYS`, `RETURN_MAIL_CAP_COUNT` | at most 25 sends per run; at most 1 email per person per 14 days across campaigns (a campaign is also never repeated to one person) |
| `RETURN_MAIL_DRYRUN_DIR` | where `dry_run` writes (default: a folder under the system temp directory) |

## Safeguards in code

- `send` is refused unless: a key, a signing secret, https links, a From on the verified domain, wording without the `[PLACEHOLDER]`
  marker, and an approved fingerprint equal to the wording being sent (so the text that goes out is the text that was approved).
- Never emailed: ids that are not real account ids (chat-only, anonymous), people without a valid address, Apple relay addresses,
  iOS and chat-channel accounts, anyone suppressed. If the suppression list or the send log cannot be read, nobody is emailed.
- Each email is claimed before the provider is called, in one database call (`vibebuild_claim_return_mail`) that checks the
  suppression list, the one-per-campaign key and the frequency cap under a per-person lock. Two runs, or two campaigns at once, cannot
  both send, and only one run can take a failed email back. `backend/test/db/returnMailClaim.test.mjs` runs it on a real PostgreSQL with concurrent callers (against `DATABASE_URL_TEST` if set, else a throwaway local cluster; skipped when neither exists) and fails if the advisory lock is removed. `npm run test:db`.
- A retry is byte-identical to the first attempt (project, visit count and link expiry are stored at the claim) and uses the same
  provider idempotency key. A 5xx or dropped connection is retried for 20 hours (the provider keeps the key 24 hours), and a retry is held to the same frequency cap; a 409 from the
  provider means "already has it" and is never sent again (the row stays pending, and after 24 hours closes as `unknown`: terminal, still counted toward the cap); a refusal of the message or address is final.
- Only addresses confirmed in the auth system, and equal to the address on file, are written to; if that cannot be read, nobody is.
- The "your app has N visits" email is only for an app with at least one visit; an unknown count is never written as a number.
- No app name or any typed text is in a message. No address is written to a log, a file or an event. Dry-run files are created readable by the owner only, carry a masked address and placeholder links (never live signed ones).
- The placeholder check folds Unicode, ignores spaces, zero-width characters and case, looks at the subject, every line and the call to action together, and treats any non-ASCII character as unapproved; rendering refuses non-ASCII wording. The fingerprint gate still applies on top.
- Every email carries a signed one-click unsubscribe (`List-Unsubscribe` and `List-Unsubscribe-Post: List-Unsubscribe=One-Click`);
  opening the link in a browser only shows a button (scanners that open links change nothing). Permanent bounces and complaints
  reported by the provider suppress the person and the address. Suppression is also kept as a hash of the address and survives account deletion (the user id is removed, the hash stays), so someone who unsubscribed and signs up again with the same address is not written to. Account deletion removes the send log.
- Tracked links record `tracked_link_clicked` (once per 10 minutes per link, not for known link scanners, not for HEAD requests),
  then redirect to the app with `?vb_via=<campaign>`; the web app then marks that day's `app_open` with `returned_via`. Clicks can
  still include some security scanners that look like browsers: read click rates as an upper bound, and the return as the real signal.

## Approving and starting (owner steps, in order)

1. `node backend/scripts/return-mail.mjs preview` and read the two rendered messages. Replace the placeholder wording in
   `lib/returnMailTemplate.js` with the approved text (remove every `[PLACEHOLDER` marker) and run `preview` again for the new fingerprint.
2. Apply the migration (`20261129000000_return_mail.sql`; `20261129000100_app_events_project_id_index.sql` is the optional index for per-project queries). Confirm in the auth settings that email confirmation is required for every sign-up path. Give the API a `vibebuild.cc` hostname and set `RETURN_MAIL_PUBLIC_BASE` to it. Set the secrets on the API app: `RETURN_MAIL_SECRET`, `RETURN_MAIL_RESEND_API_KEY`,
   `RETURN_MAIL_WEBHOOK_SECRET`; point the provider's webhook at `/api/return-mail/webhook` for bounce and complaint events.
3. `RETURN_MAIL_MODE=dry_run`, then `node backend/scripts/return-mail.mjs run lapsed_visits`: reads the real candidates, writes the
   exact files, sends nothing. Read a few.
4. Set `RETURN_MAIL_APPROVED_FINGERPRINT` and `RETURN_MAIL_MODE=send`; run one campaign (at most 25 emails).

Switch off at any time: `RETURN_MAIL_MODE` unset. Unsubscribe and click links keep working while it is off.

## Who gets written to

`findLapsed`: apps that finished building 3 to 30 days ago, whose creator has no `app_open`, `login`, build, change or publish in
the last 3 days and no newer app. The visits campaign picks the creator's most visited published app.
