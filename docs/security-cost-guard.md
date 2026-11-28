# Cost guard: identity, caps and a global daily budget for every route that spends money

Status 2026-11-28: code and tests on a PR, NOT deployed. Migration file written, NOT applied. Builds on `docs/security-generate-auth.md`
(the token gate, which has been in `report` mode since 11-23 and still is in production: that is why the bypass below is open today).

## The finding, verified

`POST /api/projects/generate` takes `userId` from the body. In production `GENERATE_AUTH_MODE` is `report` (the default), so the
token is only counted, never required. Everything that limits a person is keyed on that body id:

- hourly cap (30/h, in memory), daily fair-use cap (30/day, `subscription_usage` rows): a new id is a new quota;
- the daily row was written only AFTER the worker accepted the job, and the hourly slot only after dispatch, so parallel requests all
  passed the check before any was counted (race);
- ids can be minted without any proof: `POST /api/auth/register` with no token creates an anonymous `users` row for any id, which
  `lib/actAs.js` then treats as a real actor on tweak, retry, export-apk, fork (and `POST /api/projects/save` checked nothing).

Confirmed in code and reproduced in `backend/test/integration/cost-guard.test.mjs` (the "BYPASS" test and the report-mode IP test).
The finding's wording is partly off: the verified-token gate exists, it is simply not switched on. Also found, not in the finding:

| Endpoint | Costs | Before | Now |
|---|---|---|---|
| `POST /generate` | model + worker build | body id; token counted only (report); caps keyed on body id; race | token or signed internal id only (enforce); per-IP, per-person (atomic), global budget, kill switch |
| `POST /:id/tweak` | model + worker | anonymous ids allowed; only 50 tweaks per project | strict identity (enforce); per-IP, per-person hourly, budget |
| `POST /:id/retry` | model + worker | anonymous ids allowed; no cap at all | same |
| `POST /plan` | Haiku call | limit keyed on the BODY id (a new id per request = unlimited); no budget | limit keyed on the verified token, else the address; budget |
| `POST /suggest-ideas` | Haiku call | no auth, no limit at all | per-IP window and budget; over it the built-in ideas are served |
| `POST /:id/export-apk` | Gradle build on the worker | anonymous ids allowed; no cap | strict identity (enforce); per-IP, per-person |
| `POST /save` | stored bundle (50 MB) + GitHub repo | no identity check at all | strict identity (enforce); per-IP, per-person |
| `POST /:id/fork` | worker + GitHub repo | anonymous ids allowed | strict identity (enforce); per-IP, per-person |
| `/api/deploy/*`, `/api/domains/*` | deploy server | actor check (anonymous ids allowed) | unchanged (not model spend) |
| Telegram bot | `/generate` over loopback | signed internal header | unchanged path, now also under the per-person caps and the budget; exempt from the IP window (they all share loopback) |

Not covered here: the platform AI proxy for generated apps (`vibe.ai`, repo `platform/`, a separate service: its own daily cap is
still a proposal), the worker's own port 3456 (needs `x-worker-secret`; known exposure, rotation parked by the owner), the screenshot
service.

## What changed

1. **Identity** (`lib/generateAuth.js`, `lib/actAs.js`). With `GENERATE_AUTH_MODE=enforce`: `/generate` accepts only a valid access token for
   the SAME user as the body, or a valid internal signature. No token or an invalid/expired token: **401** `auth_required` (with `reason`).
   A valid token for another user: **403** `identity_mismatch`. The other costed routes lose the anonymous-id exemption
   (`denyUnlessCostActor`). In `report`/`off` nothing changes. Default stays `report` (owner-documented rollout), see the rollout order.
2. **Atomic per-person caps** (`services/fairUse.js reserveGeneration`, `lib/costGuard.js`). The usage row is inserted BEFORE dispatch
   and counted; over the limit the request deletes its own row and gets 429 `fair_use_limit`. A failed dispatch gives the row, the hourly
   slot and the budget back. Parallel requests can never exceed the cap (a tie at the boundary may refuse all contenders: safe side).
3. **Per-IP caps** (`costGuard.precheck`, per machine, in memory): builds 120/h and 600/day per address, LLM routes 120/h (20/h when the
   caller proved nothing), heavy routes 60/h. Counted on `req.ip` (`trust proxy 1`, Fly appends the client address). Internal (signed)
   callers skip the IP window.
4. **Global daily budget** (`costGuard.book`, database, migration `20261128000000_vibebuild_spend_budget.sql`). Pattern of the Audexa radio
   budget: ceiling in code (`HARD_CEILING_USD = 10`; `VIBEBUILD_DAILY_BUDGET_USD` can only LOWER it), list prices floored (generate and
   retry 0.05, tweak 0.03, plan and ideas 0.004; env can only raise them), counters in the database (shared by machines, survive restarts),
   fails CLOSED in enforce mode when the store is unusable, no in-memory store outside tests, alerts at 80% and at the ceiling (one per
   day, failure-reporter email), an operator pause row (no deploy or restart).
5. **Kill switch** `VIBEBUILD_KILL_SWITCH`: unset, `0`, `false`, `off`, `no` = running; ANY other value stops every costed route (503). Active in every mode.

Env knobs (all clamped; unreadable values fall back to the default, never to "unlimited"): `COST_GUARD_MODE` (default `enforce`),
`VIBEBUILD_BUDGET_MODE` (default `report`), `VIBEBUILD_DAILY_BUDGET_USD`, `VIBEBUILD_PRICE_<KIND>_USD`, `COST_IP_BUILDS_PER_HOUR`,
`COST_IP_BUILDS_PER_DAY`, `COST_IP_LLM_PER_HOUR`, `COST_IP_ANON_LLM_PER_HOUR`, `COST_IP_HEAVY_PER_HOUR`, `COST_USER_<KIND>_PER_HOUR`.
Typos in a mode value mean `enforce`, never `off`.

## What the app sees (old versions keep working for legitimate users)

| Case | Status | Body | Old Android (<= 2.7.5) shows |
|---|---|---|---|
| no / invalid / expired token (enforce) | 401 | `{error:"Sign in again to start a build.", code:"auth_required", reason}` | "HTTP 401: Sign in again to start a build." (no sign-out, retry works) |
| token for another user | 403 | `{error, code:"identity_mismatch"}` | "HTTP 403: ..." (never happens for the real app: it sends its own id) |
| person caps | 429 | fair-use body (unchanged) or `{error, code:"user_hourly"}` | the server sentence, plainly |
| IP cap, budget ceiling | 429 | `{error, code:"ip_limit"|"daily_capacity"}` | the server sentence, plainly |
| kill switch, store down, operator pause | 503 + `Retry-After` | `{error, code:"paused"|"budget_unavailable"}` | "HTTP 503: <sentence>" |

Evidence the real clients are compatible: Android has sent `Authorization: Bearer` on every API call since 2026-10-05 (#13; `AuthInterceptor`,
`SseStreamReader`), the web the same (`withAuth`), both send the signed-in id as `userId`, and both treat a non-200 as an error text only
(the app does not sign out on 401). Sign-in is required before building (no guest mode in either client). `stream:true` clients keep the SSE path.
Plan and suggest-ideas keep working without a token (small per-IP allowance); over the limit suggest-ideas still answers 200 with built-in ideas.

## Risks (read before enforcing)

- **Expired tokens.** An Android session left in the background past the token lifetime may send a stale token on its first tap: 401, and
  the next tap works once the SDK has refreshed. Watch `token_invalid` for current Android versions. A client follow-up (refresh before the
  stream starts, friendlier 401 text in all 40-odd languages) needs an app release and is not in this PR.
- **Anonymous users do not exist for generation** (no guest mode; the iOS app is retired), so enforce mode creates no new lockout there. No
  install-token system was built: it would need a client release, and Supabase anonymous sign-in would give a guest a real JWT that passes this
  same gate if guest mode is ever wanted. Old iOS or script clients that send no token will get 401.
- **Shared addresses.** Campus or carrier NAT shares one IP: 120 builds/h and 600/day per address is far above any realistic group today; raise
  with `COST_IP_*` (clamped) if the 429 rate shows real users.
- **Per machine.** IP and hourly windows are per Fly machine (reset on restart/deploy); with N machines the effective cap is N times higher. The
  daily per-person cap and the budget are in the database and exact. The IP window is a damage limit, the budget is the hard stop.
- **SMS/WhatsApp bot** (`sms-bot/`, not live) still sends no signature: its builds get 401 once auth is enforced (see `security-generate-auth.md`).
- **Budget price is a list price, not metered spend** (real cost is about 0.01 per build on the direct path). Today's volume (about 8 builds a day) is
  far below the ceiling (200 builds at 0.05); raising the ceiling needs a code change on purpose.
- The `subscription_usage` insert now happens before dispatch; if the table is unreadable the guard allows the build and the budget (database)
  is the backstop; if both are down in enforce mode builds stop (they could not be saved anyway).

## Rollout order (owner runs the steps that touch Fly or the database)

1. **Merge the PR to main** (deploy rule), then deploy `backend/` from a clean checkout of main. Defaults after deploy: `GENERATE_AUTH_MODE` report
   (unchanged), `COST_GUARD_MODE` enforce (IP + atomic person caps + kill switch active), `VIBEBUILD_BUDGET_MODE` report (books if the RPC exists,
   logs if not, never refuses). No secret change needed. Deploy at a quiet moment (in-flight SSE streams drop on any deploy).
2. **Apply the migration** `backend/supabase/migrations/20261128000000_vibebuild_spend_budget.sql` to the Replitor project (new objects only). Run
   the verify query in its header (no rows for anon/authenticated). Check: `GET /api/generate-auth/stats` (header `x-worker-secret`, do not paste it)
   shows `costGuard.today.bookedUsd` rising after a build and no `would_budget_unavailable`.
3. **Watch 24 h** of report mode for the budget (`would_daily_capacity` must be 0; `bookedUsd` about 0.05 x builds) and the auth classes
   (`totals`/`byVersion` as in `security-generate-auth.md`; expect `token_match` for web and Android, `wouldBlock` about 0 from current versions).
4. **Turn the budget on:** `flyctl secrets set VIBEBUILD_BUDGET_MODE=enforce -a vibecoder-api`.
5. **Turn identity on** once step 3 shows no real users in `no_token`/`token_invalid`: `flyctl secrets set GENERATE_AUTH_MODE=enforce -a vibecoder-api`.
   (Each `secrets set` restarts the machines.)
6. **First 24 h after each flip, watch:** 429 rate (`costGuard.totals`: `ip_limit`, `user_hourly`, `daily_capacity`; log lines
   `[cost-guard] mode=... decision=...`), unauthorized rate (`401 auth_required`: `generate-auth` totals `no_token`, `token_invalid`, per version),
   `build_refused` events and their email alerts (reason `auth_required`/`limit`), builds per day vs before (`app_events` build_started), support
   mail. Alerts that mean act now: `capacity:vibebuild_budget_80pct`, `capacity:vibebuild_budget_ceiling`, `capacity:vibebuild_budget_store`.
7. After the merge and each deploy: record the main SHA and Fly release in `docs/DEPLOYED.md`, and compare the deployed tree with origin/main.

**Stop spending now (no deploy):** `update public.vibebuild_spend_control set paused = true, reason = '...' where name = 'pause';` (takes effect on the
next costed request in enforce budget mode), or `flyctl secrets set VIBEBUILD_KILL_SWITCH=on -a vibecoder-api` (works in every mode; restarts).

## Rollback

- Identity too strict: `flyctl secrets set GENERATE_AUTH_MODE=report -a vibecoder-api` (instant for clients, restarts the machines).
- Budget refusing wrongly or the database function broken: `flyctl secrets set VIBEBUILD_BUDGET_MODE=report -a vibecoder-api` (or `off`). Raise nothing: the ceiling cannot be raised by env.
- IP/person caps too tight: raise `COST_IP_*` / `COST_USER_*`, or `COST_GUARD_MODE=report` (counts, refuses nothing) or `off`.
- Full code rollback: `flyctl releases rollback <previous> -a vibecoder-api`. The migration can stay (unused); to remove it run
  `backend/supabase/rollback/20261128000000_vibebuild_spend_budget.down.sql` AFTER setting the budget mode to report or off.
- Everything in the data model is additive: no existing table or row changes. A reservation row that was deleted or left behind only moves a
  person's daily count by one.
