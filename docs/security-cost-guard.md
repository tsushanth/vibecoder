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
   above a floor, counters shared by all machines, fails closed in enforce mode when the store is unusable (unless `VIBEBUILD_BUDGET_FAILURE_MODE=open`), no in-memory store outside tests,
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

## Modes

`COST_GUARD_MODE` (the per-address windows) and `VIBEBUILD_BUDGET_MODE` (the budget) are each `off | report | enforce`, both defaulting to
**report**: decisions are counted and persisted but nothing is refused. `COST_USER_MODE` (the per-person windows) defaults to `enforce`,
because the hourly caps on generate and plan existed before and stay on; the person is identified by the proven id, not by the address. `0/false/no` read as `off` (with a warning); any other unrecognised
value reads as `enforce`, so a typo never switches protection off. `GENERATE_AUTH_MODE` is unchanged (`report` by default).

`VIBEBUILD_BUDGET_FAILURE_MODE` (`closed` | `open`, default `closed`) decides what **enforce** budget mode does when the budget store cannot be read
or written (the database is down, the call times out, the migration is missing). See "When the budget store cannot be read" below. Anything
other than `open` reads as `closed`, with a warning.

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

## When the budget store cannot be read

The daily budget lives in the database, so every costed call in enforce mode depends on one extra round trip. When that round trip fails
(error, malformed answer, or no answer within `COST_BUDGET_RPC_TIMEOUT_MS`) there are only two honest choices, and
`VIBEBUILD_BUDGET_FAILURE_MODE` picks one. It applies only when `VIBEBUILD_BUDGET_MODE=enforce`; in report mode a failure already means
"allow and log".

| | `closed` (default) | `open` |
|---|---|---|
| The call | refused, 503 `budget_unavailable`, `Retry-After: 120` | allowed |
| The booking | none | none: the day's total and the pool caps **undercount** while the store is down |
| Worst case | building stops for everyone for as long as the store is unreadable, including when the store is a side dependency that is down on its own | spend can pass the daily ceiling by what the other limits admit in that time |
| Still applied | everything | kill switch, per-address and per-person windows, the per-person daily build cap, identity checks |
| Alert | `capacity:vibebuild_budget_store` through the failure reporter on every refusal (the reporter de-duplicates) | `capacity:vibebuild_budget_store_open`, **once per `COST_BUDGET_FAILURE_ALERT_MINUTES` (default 30) per machine**, with one log line; every pass-through is counted as `budget_unavailable_open` in the stats and written as a `rate_limited` row with `cap=budget_unavailable_open`, `mode=enforce`, `status=200` |

What `open` costs, in plain terms:

- **The ceiling is not a hard limit during an outage.** The bound is the in-memory per-address and per-person windows (per machine, reset on
  restart) and the database-backed per-person daily build cap, which is a separate read that already fails open. With the defaults one proved
  person can start at most 30 builds a day (the daily cap), and at most 30 in any hour; the number of people multiplies that. Size that against the booked list price
  (about 0.10 a build) before choosing `open`.
- **The operator pause flag cannot be honoured**, because it lives in the same store. The kill switch (`VIBEBUILD_KILL_SWITCH`, an
  environment value) still works and is the way to stop spending during an outage.
- **Bookings made while the store is down are never recorded**, so after recovery the day's total is lower than the real list-price spend. The
  next day starts clean.
- **A slow store still costs time.** A failing call waits up to `COST_BUDGET_RPC_TIMEOUT_MS` (default 2.5 s) before it is allowed; `open` removes
  the refusal, not the wait. There is no circuit breaker yet, so during an outage every costed call pays that wait.
- **A missing database setting reads as an outage.** A process with no spend store wired at all takes the same path; the log line then says
  "no spend store configured". Do not use `open` to paper over a deploy that lost its database settings.
- The alert window is per machine and in memory: two machines each alert once per window, a restart alerts again.

`closed` suits a spend limit that must hold (a model bill with no other cap). `open` suits a spend limit that is a safety net behind other
limits, where an unreadable counter should degrade the safety net and not the product. The default is unchanged (`closed`); nothing changes
until the variable is set.

## Usage meter and plain 429 messages (flag `VIBEBUILD_USAGE_METER`, default off)

`GET /api/usage[?projectId=<id>]` returns the signed-in person's own fair-use numbers so the app can show them before a limit is hit:

```json
{ "ok": true, "now": "...", "builds": { "used": 4, "limit": 30, "left": 26, "resetsAt": "2026-11-30T00:00:00.000Z" },
  "tweaks": { "used": 7, "limit": 50, "left": 43 } }
```

- Off by default: with the variable unset the route answers 404, as if it did not exist. It also answers 404 when `VIBEBUILD_ALL_FREE` is
  off, because the numbers describe the fair-use caps, which are the only caps while everything is free.
- Identity is the verified access token only (a `userId` in the query is ignored). No token or a bad token is 401, a sign-in outage is 503.
  Chat-channel visitors without an account token get nothing: their limits are per chat and in memory, not a per-person count.
- One source of truth: the counts come from `services/fairUse.js` (`countTodayUsage`, `countProjectTweaks`), the same rows and the same
  configured limits (`VIBEBUILD_FAIR_USE_DAILY_GENERATIONS`, `VIBEBUILD_FAIR_USE_TWEAKS_PER_PROJECT`) that the limits themselves use. A failed
  lookup is returned as `used: null` (unknown), never as zero. `tweaks` is present only with `projectId`, has no reset time (the limit is for
  the life of the project), and the answer contains no user id and no project id.
- The meter shows the daily build count and the per-project tweak count. It does not show the hourly windows or the global daily budget:
  those are per machine or shared by everyone, not a per-person number.
- With the same flag on, the guard's 429 bodies for limits that lift on a clock also carry `resetsAt` (ISO time): the next UTC midnight
  for `user_daily` and `daily_capacity`, the time the oldest call in the hour leaves the window for `user_hourly` and `ip_limit`. With the flag
  off the bodies are exactly what they were. The fair-use 429s (`fair_use_limit`) already carry `scope`, `limit` and, for the daily one,
  `resetsAt`.
- The web app reads these fields (build flag `NEXT_PUBLIC_USAGE_METER=1`) to say which limit was hit and when it lifts, in the person's
  language. Old clients ignore the extra fields and keep showing the server sentence.

## Soak read-out (report mode)

`scripts/cost-guard/soak-readout.mjs` summarises what report mode did over the last N hours so the enforce decision rests on numbers. It
is read-only: the query is a single SELECT (checked in code before it runs), the session is made read-only by the server
(`default_transaction_read_only=on`), and the query returns aggregates only, so no user id, address, token or prompt can be printed.

```
node scripts/cost-guard/soak-readout.mjs --psql --hours 24 [--logs fly-logs.txt]     # psql with the PG* variables of your shell
node scripts/cost-guard/soak-readout.mjs --print-sql --hours 24                     # the one SELECT, for the SQL editor
node scripts/cost-guard/soak-readout.mjs --input result.json --hours 24             # a saved result, needs no credentials
```

It prints: `rate_limited` rows by route, cap and mode (with the number of decisions each throttled row stands for), the clients (source and app
version) behind the would-be refusals, distinct people named on the rows against people who started a build, and each day's booked list price
against the ceiling with every pool against its own cap. With `--logs` (text from `flyctl logs`) it adds counts from the `ip-check` and `callers`
lines: whether the chosen address equals `fly_client_ip`, and the tokenless share per route and app version (no address is kept).

What it cannot tell you: the guard writes its decisions without a person id, so how many distinct people a would-block affects is not
countable; only the older per-route caps carry one.

## What the app sees

| Case | Status | `code` | Old Android shows |
|---|---|---|---|
| no / invalid / expired token (enforce) | 401 | `auth_required` | "HTTP 401: Sign in again to start a build." (no sign-out) |
| token for another user | 403 | `identity_mismatch` | "HTTP 403: ..." |
| sign-in service unavailable | 503 + `Retry-After` | `auth_unavailable` | "HTTP 503: ..." |
| person caps | 429 | `fair_use_limit`, `user_hourly`, `user_daily` | the server sentence, plainly |
| address cap, budget ceiling | 429 | `ip_limit`, `daily_capacity` | the server sentence, plainly |
| kill switch, operator pause, store down | 503 + `Retry-After` | `paused`, `budget_unavailable` | "HTTP 503: ..." |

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
5. `VIBEBUILD_BUDGET_MODE=enforce` once the partition numbers look right (`would_daily_capacity` about 0). Decide
   `VIBEBUILD_BUDGET_FAILURE_MODE` (closed or open) before this step: it sets what an unreadable store does in enforce mode.
6. `GENERATE_AUTH_MODE=enforce` last, after seven days with about zero `no_token` / `token_invalid` from current app versions, and the checklist above.
7. After each flip watch, for 24 h: the 429 mix by cap, the 401/403/503 mix by app version, `build_refused` events, builds per day, and the
   `capacity:vibebuild_budget_*` alerts. Record the main SHA and the Fly release in `docs/DEPLOYED.md`.

## Rollback

Every control is an environment value or a code rollback; nothing in the data model changes existing rows.

- identity too strict: `GENERATE_AUTH_MODE=report`; address/person windows too tight: raise the `COST_*` values or `COST_GUARD_MODE=report`;
  budget refusing wrongly: `VIBEBUILD_BUDGET_MODE=report`;
- store outage refusing builds: `VIBEBUILD_BUDGET_FAILURE_MODE=open` (or `VIBEBUILD_BUDGET_MODE=report`); `VIBEBUILD_USAGE_METER` unset removes the meter route and the `resetsAt` fields;
- full rollback: `flyctl releases rollback <previous> -a vibecoder-api`; the migration can stay unused, or run
  `backend/supabase/rollback/20261128000200_vibebuild_spend_budget.down.sql` after setting the budget mode to report or off.

## Known behaviours

- The address and hourly windows are per machine and reset on restart; the daily per-person cap and the budget are exact (database).
- Two parallel requests at a person's last daily slot may both be refused (safe side).
- The booked price is a list price, not metered spend.
- Several addresses behind one carrier or campus network share one bucket per /64 or per IPv4.

## vibe.verify spend (platform proxy)

`vibe.verify` (email checks and business-address finding, `platform/verify/`) runs in the vibe-proxy app, not in this API, so it cannot call `costGuard.book`. It has its own guard with the same shape (`platform/verify/spend.js`): `VERIFY_BUDGET_MODE` off | report | enforce, default **enforce** (a call that would pass the ceiling is not made and the app gets `unknown`), a daily ceiling the environment can only lower (`VERIFY_DAILY_BUDGET_USD`, default 0.5, in-code maximum 10), a kill switch (`VERIFY_KILL_SWITCH`, or `VIBEBUILD_KILL_SWITCH` when set on the proxy) under which no provider call is made, and a store failure that never blocks the app. Per-project quotas, the metering ledger and the go-live steps are in `docs/vibe-verify-operator.md`.
