# vibe.verify: operator notes

Design and go-live notes for `platform/verify/`. The creator-facing text is `docs/vibe-verify.md`; the page the crawler's User-Agent points to is `web/src/app/verify-bot/page.tsx`.

## What it is

`vibe.verify.email`, `vibe.verify.find` and `vibe.verify.report`, served by `vibe-proxy` (`platform/verify/`): routes `POST /<app>/verify/{email,find,report}`. Usage is metered; nothing is charged. Providers sit behind an injected interface (`providerKit.js`): one adapter for email verification and one for web search (`platform/verify/emailAdapter.js` and `searchAdapter.js`, which are the only files that know a provider's host, request shape and result vocabulary); the tests run on fakes.

`find`: given a website, or the best organic search result for the business, read the home page and up to 3 contact or about pages, else ask the search provider for pages of that one domain; verify at most 3 candidates; only a role mailbox published on the business's own domain is ever returned. Every fetch goes through `pinnedFetch.js` (the host is resolved once, every answer checked, the connection made to that address), `robots.js` (linear-time matcher, capped rule count and lengths, an unreadable or oversize robots.txt means "do not crawl"), one request per second per host per process, one deadline over headers and body for each request and one deadline for the whole find.

## Switches

| where | setting | default | effect |
|---|---|---|---|
| vibe-proxy | `VERIFY_ENABLED` | unset = off | exactly `true` mounts the service. Off: the verify paths are not routes at all (404 like any unknown path, nothing metered, no table touched) |
| vibe-proxy | `VERIFY_EMAIL_API_KEY`, `VERIFY_SEARCH_API_KEY` (Fly secrets) | unset | without a key the call answers `unknown/unavailable` |
| vibe-proxy | `VERIFY_EMAIL_API_BASE`, `VERIFY_SEARCH_API_BASE` | unset | optional https base URLs replacing the providers' default hosts (a sandbox) |
| vibe-proxy | `VERIFY_BUDGET_MODE` | `enforce` | `enforce` skips a call that would pass the daily ceiling (the app gets `unknown`); `report` books and counts only (dry run); `off` books nothing |
| vibe-proxy | `VERIFY_DAILY_BUDGET_USD` | 0.5 (max 10 in code) | platform-wide ceiling per UTC day of booked estimates |
| vibe-proxy | `VERIFY_KILL_SWITCH` (or the API's `VIBEBUILD_KILL_SWITCH` set on this app) | running | any value other than unset/0/false/off/no stops every provider call; apps get `unknown/paused`. Read at start: change it and restart the machines |
| vibe-proxy | `VERIFY_FREE_VERIFICATIONS_PER_MONTH`, `VERIFY_FREE_FINDS_PER_MONTH`, `VERIFY_FINDS_PER_DAY`, `VERIFY_REQUESTS_PER_DAY` | 50 / 10 / 200 / 500 | per-project quota defaults |
| vibe-proxy | `VERIFY_IP_EMAIL_PER_HOUR`, `VERIFY_IP_FIND_PER_HOUR`, `VERIFY_IP_GLOBAL_PER_HOUR`, `VERIFY_USER_EMAIL_PER_HOUR`, `VERIFY_USER_FIND_PER_HOUR` | 20 / 10 / 60 / 30 / 5 | per-address (IPv6 per /64, per app and across all apps) and per-person windows, on top of the proxy's own limits |
| vibe-proxy | `VERIFY_MAX_CONCURRENT_FINDS`, `VERIFY_FIND_DEADLINE_MS`, `VERIFY_FETCH_TIMEOUT_MS`, `VERIFY_REFUNDS_PER_DAY` | 4 / 25000 / 10000 / 20 | finds in flight per process (beyond it: `unknown/busy`), whole-find deadline, per-request deadline, give-backs per project per day |
| vibe-proxy | `VERIFY_COST_VERIFY_MICROS`, `VERIFY_COST_SEARCH_MICROS` | 3900 / 7000 | unit cost estimates (millionths of a dollar) used by the ledger and the budget: set them from the providers' price lists |
| vibe-proxy | `VERIFY_BOT_INFO_URL` | `https://vibebuild.cc/verify-bot` | the page in the crawler's User-Agent |
| API | `VIBE_VERIFY_ENABLED` | off | deploy and the tier sweep set `declared` and `unlocked` per app (below) |
| worker | `VIBE_VERIFY_ENABLED` (with `VIBE_PROXY_ENABLED=true`) | off | teaches the generator `vibe.verify`, checks it statically, and appends the verify client to `vibe.js` for apps that use it |
| web | `NEXT_PUBLIC_VERIFY_REMOVAL_CONTACT` (build time) | unset | the removal contact shown on the crawler page |

A bad numeric value never stops the proxy: the default is used and the setting name is logged as `verify_config_warning`.

## Unlock, per app

An app's calls are answered only when its row in `platform.verify_app_settings` has `unlocked = true`, which needs both `declared` (the deployed app's code mentions `vibe.verify`, read from the root files of its bundle at deploy time) and a verified creator (a confirmed email or phone in Supabase Auth). The deploy hook sets both; the 15-minute sweep keeps `unlocked` in step with the creator's verification and never unlocks an app that did not declare it. Every `.html`, `.js` and `.mjs` file of the bundle in any folder is read (up to 300 files, 1 MB each) and matches inside comments are ignored; an unreadable bundle stays locked. Quotas can be overridden per project: `POST /admin/apps/:app/verify {overrides}`.

## Metering and spend

Migration `platform/store/migrations/010_verify.sql` (not applied by the change) adds `platform.verify_app_settings`, `platform.verify_ledger` (one row per call that did provider work: project, kind, outcome, billable units, estimated cost, calls made, keyed address hash, day), `platform.verify_app_suppressions` and `platform.verify_suppressions`. `billable_units` is 1 only for a `find` that returned a verified ok address, and a database check forbids anything else: **email checks are never billable by design** (changing that needs a migration). The units are a number in a table; nothing prices them. No address, business name, IP or page text is stored. `GET /admin/apps/:app/verify/ledger?days=N` rolls the ledger up. Usage also appears in the daily rollup as `verify_email`, `verify_find`, `verify_report`.

Spend is booked in a platform-wide daily counter (`verifyspend:<day>`), in `enforce` mode by default with a low ceiling, mirroring `backend/lib/costGuard.js` (same mode words, a ceiling the environment can only lower, a kill switch, estimates rather than metered spend, never blocks the app). It is mirrored, not called, because the guard lives in the API process and this primitive runs in vibe-proxy. The worst case of a find is booked up front and replaced by the calls that really happened. Refunds of a project's unit after a provider failure happen only when the provider certainly did no work (auth, credits, rate limit, 5xx) and at most `VERIFY_REFUNDS_PER_DAY` times per project per day; a timeout, or any failure after a paid call, is never given back. A daily ceiling means one abuser can use up the day for everyone; the per-address, per-person, per-project and concurrency limits are what keep that unlikely.

## Suppression and retention

`vibe.verify.report` (signed-in user) suppresses an address for that project only (`verify_app_suppressions`), and only when it is the address that user is registered with in the app: a user report about anyone else's address is accepted and ignored, so check-then-report cannot be used to make an app treat another person's address as dead. Bounces of other people's addresses are a platform signal: the operator admin route today, verified mail-bounce data later. The platform-wide list (`verify_suppressions`) is written only by the operator (`POST /admin/apps/:app/verify/suppress`, for removal requests and known hard bounces) or, later, by verified provider bounce data; an app can never write it. `find` never returns a suppressed address, and a platform-wide match answers `email` like any dead mailbox, so the list cannot be read. Addresses are stored only as an HMAC derived from `VIBE_MASTER_KEY`: rotating that key invalidates every stored hash, which empties both lists in effect. Retention: `store.purge` (run at start and daily) clears `address_hash` from ledger rows older than 90 days (the metering counts stay) and drops project suppressions older than 180 days.

## Before it can go live

1. Apply `010_verify.sql` to the vibe-proxy database (`node store/migrate.js`) and check the grants.
2. Add Fly secrets `VERIFY_EMAIL_API_KEY` and `VERIFY_SEARCH_API_KEY` on vibe-proxy (new secrets only).
3. Set `VERIFY_ENABLED=true` on vibe-proxy, deploy from main, watch `verify_config_warning` and the `[verify-spend]` log lines; `GET /admin/apps/<app>/verify` shows quotas and counters.
4. Set `VIBE_VERIFY_ENABLED=true` on the API (deploy hook and sweep), then on the worker once the first live call works.
5. One live smoke call per provider; confirm how each reports a bad key or no credit (the adapters map the documented error statuses and an `error` field in a 200 to short codes); read both providers' resale terms.
6. Deploy the web page `/verify-bot` with `NEXT_PUBLIC_VERIFY_REMOVAL_CONTACT` set to a mailbox that is read, before the crawler can run. The page answers 404 until the website has `VERIFY_BOT_PAGE=on`.
7. Drills: the kill switch (restart after changing it), and a generated app that uses `vibe.verify` kept working with the feature off (it answers 404, the SDK resolves `unknown`).

## Rollback

Unset `VERIFY_ENABLED` (the routes disappear; apps get `unknown` from the SDK), or set `VERIFY_KILL_SWITCH=on` and restart (no provider calls). The migration only adds tables.
