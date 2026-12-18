# Cost guard: identity, caps and a daily budget for every route that spends money

Design and operating notes for `backend/lib/costGuard.js` and the code around it. Builds on `docs/security-generate-auth.md` (the
sign-in gate for `POST /api/projects/generate`).

## What it does

Every route that can spend money passes the same checks, cheapest first:

1. **Kill switch** (`VIBEBUILD_KILL_SWITCH`). Unset, `0`, `false`, `off`, `no` = running; any other value stops what spends (503 with
   `Retry-After`) and logs a warning. Active in every mode. It pauses only: generate, plan, suggest-ideas, retry, tweak, fork, APK export, save and
   the deploy-preview upload and revert. Reading and viewing apps, sign-up and viewing a preview keep working.
2. **Per-address window**, before any sign-in lookup on every covered route, so junk tokens cost nothing past a generous per-address lookup
   allowance. After the lookup the strict address window applies to callers who are not proved and to brand-new accounts; a proved,
   established person is limited per person, so people on one shared network are not limited as one. Callers who proved nothing also get a
   baseline per-address allowance in every mode (it is not governed by `COST_GUARD_MODE`), and windows are never keyed on an id the caller typed. The address is `Fly-Client-IP` when `FLY_APP_NAME` is set,
   else `req.ip` (`lib/clientIp.js`); IPv6 is counted per /64. Builds also have a daily spend share per address (a fraction of the ceiling).
   Our own signed bot skips the address windows.
3. **Identity** (`GENERATE_AUTH_MODE=enforce`): only a verified access token for the same user (or a valid internal signature) may act as a user id.
   401 `auth_required` (no or invalid token), 403 `identity_mismatch` (a valid token for someone else), 503 `auth_unavailable` (the sign-in
   service could not be asked: retryable, never "sign in again"). The other money routes lose the anonymous-id exemption in enforce mode.
4. **Per-person windows**: hourly per route, a daily cap on retries, and for generate an atomic daily reservation (insert the usage row,
   count, delete the row if over the limit) taken before the worker is called.
5. **Global daily budget** in the database (migration `20261128000200_vibebuild_spend_budget.sql`), following the Audexa radio budget pattern:
   ceiling in code (`HARD_CEILING_USD`; `VIBEBUILD_DAILY_BUDGET_USD` can only lower it), booked list prices that the environment can only raise
   above a floor, counters shared by all machines, fails closed in enforce mode when the store is unusable, no in-memory store outside tests,
   one alert at 80% and one at the ceiling per day, and an operator pause flag in the database that also stops the unpriced routes
   (APK export, save, fork, revert). The ceiling is split into **pool caps**, not reservations: established accounts may book up to
   `1 - COST_NEW_RESERVE` of it, new accounts (created less than `COST_ESTABLISHED_DAYS` ago, or anonymous sign-ins) up to
   `1 - COST_ESTABLISHED_RESERVE`, anonymous Telegram chats up to `COST_BOT_ANON_SHARE` and linked Telegram users up to `COST_BOT_SHARE`. The caps add
   up to more than 100% on purpose and the total ceiling is enforced on top of them, so a group that fills its own cap cannot take more, and the
   others are left at least `ceiling - that cap`; nothing is set aside for a group that has not arrived yet. A budget call that takes longer than
   `COST_BUDGET_RPC_TIMEOUT_MS` counts as a store failure: refused in enforce mode, allowed and logged in report mode; a booking that commits after
   the caller gave up is given back when the answer arrives (counted in the stats as `lateBookings`).
   **Recovery:** a booking made for a build (generate, retry) is tied to that build. The existing stuck-build cleanup route (and an interval on the
   API's own clock, every 10 minutes) calls the sweep: a hold older than `COST_HOLD_MINUTES` (default 15) whose build is still `building`, or failed with
   `DISPATCH_ERROR`, `TIMEOUT_STUCK` or `RETRY_EXHAUSTED`, is released; a hold whose build is `ready` or failed after the worker ran is simply dropped.
   When the worker hangs, a booking is therefore held for at most 15 minutes plus one sweep interval (up to 25), not for the day; the most that can be
   held at once is what the caps admitted in those 25 minutes, bounded by the pool caps.

A build is given back (hourly slot, daily row, budget booking) **only** when the worker certainly did not start it: an explicit refusal (a 4xx
except 408, or a 503), a refused connection or an unknown host. A 500, 502, 504 or 408 may be a job that is running behind a gateway, so it keeps its booking until the sweep above decides. A timeout or a dropped connection after the request left may be a running build, so it is not refunded; neither is a
build that started and then failed, a stream that ends without a result, or a dropped client.

## Tunables (all clamped; defaults shown in the code)

- `COST_IP_LOOKUP_PER_HOUR` (default 300): sign-in lookups one address may cause per hour, for everyone on it. It exists to bound the cost of junk
  tokens and is only enforced when `COST_GUARD_MODE=enforce`; raise it for a very large shared network.
- `COST_UNPROVED_<ROUTE>_PER_HOUR` (defaults equal the per-person numbers): the per-address allowance of callers who proved nothing, enforced in every
  mode. `COST_IP_ANON_LLM_PER_HOUR` is the same for plan. Report mode logs, per route and app version, how many calls arrive proved and how many
  with nothing: `[cost-guard] callers kind=generate app_version=... proved=N tokenless=M`, and the totals are in the stats (`callers`). Read it
  for a day before turning anything on.
- `COST_USER_<ROUTE>_PER_HOUR`, `COST_USER_RETRY_PER_DAY`, `COST_IP_*`, `COST_NEW_RESERVE`, `COST_ESTABLISHED_RESERVE`, `COST_BOT_SHARE`,
  `COST_BOT_ANON_SHARE`, `COST_HOLD_MINUTES`, `COST_BUDGET_RPC_TIMEOUT_MS`, `COST_ESTABLISHED_DAYS`.

## Daily budget: enforced, scaling, fail open (owner answer 87, 2026-12-16)

- **Ceiling** = `min(VIBEBUILD_DAILY_BUDGET_USD if set, min(VIBEBUILD_MAX_DAILY_BUDGET_USD, max($10, $0.50 x creators active in the last 24 h)))`.
  The hard maximum defaults to $150 a day (the environment can set 10 to 500). `VIBEBUILD_DAILY_BUDGET_USD` can only lower the result.
  `COST_PER_CREATOR_USD` changes the $0.50. "Active" = distinct `user_id` on `build_started` / `tweak_started` events in the last 24 h,
  read from `app_events` at most every 10 minutes per machine and cached. The per-address daily share stays 15% of the $10 floor.
- **Booked prices** are the measured averages: generate and retry $0.011, tweak $0.012 (mean $0.010 / $0.011 per build / change, 1 to 15 Dec,
  plus about 10% for timed-out attempts recorded as 0), revert $0.01, plan and ideas $0.004. The environment can only raise them.
- **Fail open.** If the budget store (database) cannot be read or written, the request is allowed, a `[cost-guard] budget store unusable,
  allowing (fail open ...)` line is logged and a `capacity:vibebuild_budget_store` report goes to the failure reporter (deduped and emailed to the
  owner), at most one per 10 minutes per machine. If the creator count cannot be read, the last known count is used, or the hard maximum when
  there is none, and a `capacity:vibebuild_active_creators` report is sent (at most one an hour per machine).
- **Refusal** when the ceiling is reached: 429, `code: daily_capacity`, `Retry-After: 1800`, text "Building is very busy right now. Please try
  again later." in the person's language (below). The free per-person limits are unchanged: 30 builds a day, 50 changes per project.
- **Rollback (one value):** `flyctl secrets set VIBEBUILD_BUDGET_MODE=report -a vibecoder-api` (books and counts, refuses nothing).
- **Status:** `GET /api/generate-auth/stats` (worker secret) → `costGuard.ceilingUsd`, `costGuard.ceilingRule` (floor, per creator, maximum,
  env limit, active creators, when counted), `costGuard.today`.

### Refusal language

`lib/refusalI18n.js`. The language is taken from the request (`language`/`lang` in the body, `?lang`, `x-app-language`, then
`Accept-Language`, which browsers send), else for a budget refusal from the person's last reported app language (`app_events.props.lang`,
looked up only when a refusal is sent, 800 ms at most, cached 6 h). Words: `lib/refusalStrings.json` (generated from the Android strings
`err_rate_limit` and `create_busy_body_free` by `scripts/gen-refusal-strings.mjs`, 74 languages) and `lib/refusalCapacityStrings.json` (the
capacity sentence, hand-written, not reviewed by native speakers). English keeps the guard's own sentences.

## Modes

`COST_GUARD_MODE` (the per-address windows) is `off | report | enforce`, defaulting to **report**: decisions are counted and persisted but
nothing is refused. `VIBEBUILD_BUDGET_MODE` (the budget) defaults to **enforce** since 2026-12-16 (see above). `COST_USER_MODE` (the per-person windows) defaults to `enforce`,
because the hourly caps on generate and plan existed before and stay on; the person is identified by the proven id, not by the address. `0/false/no` read as `off` (with a warning); any other unrecognised
value reads as `enforce`, so a typo never switches protection off. `GENERATE_AUTH_MODE` is unchanged (`report` by default).

In report mode the guard logs, at most once a minute, the hashed address it chose next to `fly-client-ip` and `req.ip`
(`[cost-guard] ip-check chosen=... fly_client_ip=... req_ip=...`), so the address the buckets see can be checked before enforcing.

## Persisted decisions

Every refusal (enforce) and every would-be refusal (report) is written as a `rate_limited` usage event (`lib/costDecisions.js`), throttled to
one row per route+decision+mode per 5 s with the number of decisions it stands for in `props.count`. Props: `cap` (the decision),
`route`, `mode` (`report` or `enforce`), `status`, `source`, `app_version`. Identity would-blocks of the strict routes are recorded the same
way in report mode. Example (decisions by route and app version over 7 days):

```sql
select props->>'route' as route, props->>'cap' as cap, props->>'mode' as mode, props->>'app_version' as version, sum((props->>'count')::int) as n
  from app_events where event = 'rate_limited' and props ? 'route' and created_at > now() - interval '7 days'
 group by 1, 2, 3, 4 order by n desc;
```

Live counters (this machine since its last restart, plus today's budget from the database) are on `GET /api/generate-auth/stats` behind the
worker secret (`costGuard` field).

## What the app sees

| Case | Status | `code` | Old Android shows |
|---|---|---|---|
| no / invalid / expired token (enforce) | 401 | `auth_required` | "HTTP 401: Sign in again to start a build." (no sign-out) |
| token for another user | 403 | `identity_mismatch` | "HTTP 403: ..." |
| sign-in service unavailable | 503 + `Retry-After` | `auth_unavailable` | "HTTP 503: ..." |
| person caps | 429 | `fair_use_limit`, `user_hourly`, `user_daily` | the server sentence, plainly |
| address cap, budget ceiling | 429 | `ip_limit`, `daily_capacity` | the server sentence, plainly |
| kill switch, operator pause | 503 + `Retry-After` | `paused` | "HTTP 503: ..." |
| budget store down | allowed (fail open) | | the build runs |

Response shapes keep the plain `error` string the apps read. `stream:true` clients keep their SSE path. Plan and suggest-ideas work without a
token (a small per-address allowance); over the limit suggest-ideas still answers 200 with built-in ideas.

## Before turning identity enforcement on (checklist; settings are checked, not changed, by this work)

A token is only as strong as sign-up. Confirm in the Supabase dashboard for the project the API uses:

- **Email confirmation** is required for email sign-ups (otherwise any throwaway address yields a valid token).
- **Anonymous sign-ins** are off, or accepted knowingly (they are never "established", so they only reach the unreserved share).
- **CAPTCHA / bot protection** on sign-up and sign-in is on, and email rate limits are set.
- **Which clients can obtain tokens for this project.** Tokens of other apps that share the project pass the same check; the code checks the
  token's audience (`authenticated`) and issuer (this project's auth server) but cannot tell two apps of one project apart.
- **Signup source mix**: how many accounts per day, per address, in the last two weeks.

## Rollout order

1. Merge, deploy `backend/` from main with `COST_GUARD_MODE=report` and `VIBEBUILD_BUDGET_MODE=report` (the defaults). No secret change.
2. Apply the migration; run the grants check in its header; confirm `costGuard.today.bookedUsd` rises after a build.
3. Watch at least 24 h with the persisted decisions (query above) and the `ip-check` log lines: the chosen address must differ between callers
   and equal `fly_client_ip` on Fly.
4. `COST_GUARD_MODE=enforce` only once step 3 proved the address is the caller's.
5. `VIBEBUILD_BUDGET_MODE=enforce` once the partition numbers look right (`would_daily_capacity` about 0).
6. `GENERATE_AUTH_MODE=enforce` last, after seven days with about zero `no_token` / `token_invalid` from current app versions, and the checklist above.
7. After each flip watch, for 24 h: the 429 mix by cap, the 401/403/503 mix by app version, `build_refused` events, builds per day, and the
   `capacity:vibebuild_budget_*` alerts. Record the main SHA and the Fly release in `docs/DEPLOYED.md`.

## Rollback

Every control is an environment value or a code rollback; nothing in the data model changes existing rows.

- identity too strict: `GENERATE_AUTH_MODE=report`; address/person windows too tight: raise the `COST_*` values or `COST_GUARD_MODE=report`;
  budget refusing wrongly: `VIBEBUILD_BUDGET_MODE=report`;
- full rollback: `flyctl releases rollback <previous> -a vibecoder-api`; the migration can stay unused, or run
  `backend/supabase/rollback/20261128000200_vibebuild_spend_budget.down.sql` after setting the budget mode to report or off.

## Known behaviours

- The address and hourly windows are per machine and reset on restart; the daily per-person cap and the budget are exact (database).
- Two parallel requests at a person's last daily slot may both be refused (safe side).
- The booked price is a list price, not metered spend: $0.03 for a build, a retry or a change since 2026-12-15 (before: $0.10 and $0.05).
  Measured on the build server, 1 to 15 December 2026: a build costs $0.010 on average (95th percentile $0.021), a change $0.011 ($0.024).
- Several addresses behind one carrier or campus network share one bucket per /64 or per IPv4.

## vibe.verify spend (platform proxy)

`vibe.verify` (email checks and business-address finding, `platform/verify/`) runs in the vibe-proxy app, not in this API, so it cannot call `costGuard.book`. It has its own guard with the same shape (`platform/verify/spend.js`): `VERIFY_BUDGET_MODE` off | report | enforce, default **enforce** (a call that would pass the ceiling is not made and the app gets `unknown`), a daily ceiling the environment can only lower (`VERIFY_DAILY_BUDGET_USD`, default 0.5, in-code maximum 10), a kill switch (`VERIFY_KILL_SWITCH`, or `VIBEBUILD_KILL_SWITCH` when set on the proxy) under which no provider call is made, and a store failure that never blocks the app. Per-project quotas, the metering ledger and the go-live steps are in `docs/vibe-verify-operator.md`.
