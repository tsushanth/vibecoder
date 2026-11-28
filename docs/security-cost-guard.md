# Cost guard: identity, caps and a daily budget for every route that spends money

Design and operating notes for `backend/lib/costGuard.js` and the code around it. Builds on `docs/security-generate-auth.md` (the
sign-in gate for `POST /api/projects/generate`).

## What it does

Every route that can spend money passes the same checks, cheapest first:

1. **Kill switch** (`VIBEBUILD_KILL_SWITCH`). Unset, `0`, `false`, `off`, `no` = running; any other value stops what spends (503 with
   `Retry-After`) and logs a warning. Active in every mode. It pauses only: generate, plan, suggest-ideas, retry, tweak, fork, APK export, save and
   the deploy-preview upload. Reading and viewing apps, sign-up and viewing a preview keep working.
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
   (APK export, save, fork). The ceiling is **partitioned** into pools so nobody can use the whole day: established accounts can book up to
   `1 - COST_NEW_RESERVE` of it (new users always keep their own minimum), new accounts (created less than `COST_ESTABLISHED_DAYS` ago, or
   anonymous sign-ins) up to `1 - COST_ESTABLISHED_RESERVE` (established accounts keep theirs), and our own bots (Telegram) have a pool of
   their own (`COST_BOT_SHARE`). A budget call that takes longer than `COST_BUDGET_RPC_TIMEOUT_MS` counts as a store failure: refused in
   enforce mode, allowed and logged in report mode.

A build is given back (hourly slot, daily row, budget booking) **only** when the worker certainly did not start it: a refusal, a refused
connection or an unknown host. A timeout or a dropped connection after the request left may be a running build, so it is not refunded; neither is a
build that started and then failed, a stream that ends without a result, or a dropped client.

## Modes

`COST_GUARD_MODE` (the per-address windows) and `VIBEBUILD_BUDGET_MODE` (the budget) are each `off | report | enforce`, both defaulting to
**report**: decisions are counted and persisted but nothing is refused. `COST_USER_MODE` (the per-person windows) defaults to `enforce`,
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
- The booked price is a list price, not metered spend.
- Several addresses behind one carrier or campus network share one bucket per /64 or per IPv4.
