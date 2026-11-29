# vibe.verify: operator notes (internal)

Design and go-live notes for `platform/verify/`. The creator-facing text is `docs/vibe-verify.md`. Decision record: owner 2026-11-29, offer Verify as an API with VibeBuild as the first channel, **meter everything, charge nothing** (owner rule: no charging until critical mass), no change to Calldesk pricing.

## What it is

`vibe.verify.email`, `vibe.verify.find`, `vibe.verify.report` in `vibe.js`, served by `vibe-proxy` (`platform/verify/`): routes `POST /<app>/verify/{email,find,report}`. Providers sit behind an injected interface (`providers.js`): a verifier (MillionVerifier adapter) and a search provider (Exa adapter). Tests use fakes only. Find: given website or best organic search result, read the home page and up to 3 contact/about pages (robots.txt, 1 request per second per host per process, SSRF guard on every hop), else ask the search provider for pages of that one domain; verify at most 3 candidates; only a role mailbox published on the business's own domain is ever returned.

## Switches (all default OFF or report)

| where | setting | default | effect |
|---|---|---|---|
| vibe-proxy | `VERIFY_ENABLED` | unset = off | exactly `true` mounts the service; off = routes answer 503 `verify_unavailable` |
| vibe-proxy | `MILLIONVERIFIER_API_KEY` (Fly secret) | unset | without it `email` answers `unknown/unavailable` (and `find`) |
| vibe-proxy | `EXA_API_KEY` (Fly secret) | unset | without it `find` answers `unknown/unavailable` |
| vibe-proxy | `VERIFY_BUDGET_MODE` | `report` | `off` / `report` (book and count, never refuse for money) / `enforce` |
| vibe-proxy | `VERIFY_DAILY_BUDGET_USD` | 1 (about 30 a month) | platform-wide ceiling per UTC day of booked estimates; can only lower the in-code ceiling of 10 |
| vibe-proxy | `VERIFY_KILL_SWITCH` (or the API's `VIBEBUILD_KILL_SWITCH` set on this app) | running | any value other than unset/0/false/off/no stops every provider call; apps get `unknown/paused` |
| vibe-proxy | `VERIFY_FREE_VERIFICATIONS_PER_MONTH`, `VERIFY_FREE_FINDS_PER_MONTH`, `VERIFY_FINDS_PER_DAY`, `VERIFY_REQUESTS_PER_DAY` | 50 / 10 / 200 / 500 | platform defaults for the per-project quotas |
| vibe-proxy | `VERIFY_IP_EMAIL_PER_HOUR`, `VERIFY_IP_FIND_PER_HOUR`, `VERIFY_USER_EMAIL_PER_HOUR`, `VERIFY_USER_FIND_PER_HOUR` | 20 / 10 / 30 / 5 | per-address and per-signed-in-person windows (on top of the proxy's existing per-address and per-app limits) |
| vibe-proxy | `VERIFY_COST_VERIFY_MICROS`, `VERIFY_COST_SEARCH_MICROS` | 3900 / 7000 | unit cost estimates used by the ledger and the budget |
| API (vibecoder-api) | `VIBE_VERIFY_ENABLED` | unset = off | exactly `true` makes the 15-minute tier sweep copy "creator verified" to each app (`POST /admin/apps/:app/verify {unlocked}`) |
| worker | `VIBE_VERIFY_ENABLED` | unset = off | with `VIBE_PROXY_ENABLED=true`, teaches the generator `vibe.verify` and stops flagging it in the static check |

A bad numeric value never stops the proxy: the default is used and the setting name is logged as `verify_config_warning`.

## Metering (no billing)

Migration `platform/store/migrations/010_verify.sql` (not applied by this change) adds `platform.verify_app_settings` (per project: `unlocked`, quota `overrides`), `platform.verify_ledger` (one row per call that did provider work: project, kind `verify_email`/`find`, outcome, `billable_units`, `est_cost_micros`, calls made, keyed address hash, day) and `platform.verify_suppressions` (platform-wide keyed hashes). `billable_units` is 1 only for a `find` that returned a verified `ok` address (the "pay only on success" unit) and is a number, not a charge; a database check forbids anything else. No address, business, IP or page text is stored. `GET /admin/apps/:app/verify/ledger?days=N` rolls it up.

Spend is also booked in a platform-wide daily counter (`verifyspend:<day>` in the proxy's limiter store), report mode first, mirroring `backend/lib/costGuard.js` (same mode words, ceilings that env can only lower, kill switch, estimates not metered spend). It is mirrored rather than called because the cost guard lives in the API process and this primitive runs in vibe-proxy; a cross-process call would make an optional feature depend on the API. The worst case of a find is booked up front and replaced by the actual provider calls when it finishes.

Usage also appears in the existing daily rollup as kinds `verify_email`, `verify_find`, `verify_report`.

## Free tier and the cost ceiling

Per project: 50 verifications and 10 finds a month, at most 200 finds a day, 500 verify requests a day. Worst case per project per month = 50 x 3.9 + 10 x 25.7 (2 searches and 3 verifications booked per find) = about $0.45 against the study's $0.60 ceiling; typical (pilot) cost per find is about 1.3 to 2.4 cents. These are not in the tier multiplier, so a Pro or all-free account is not multiplied.

## Abuse controls (spec 2.4)

General business addresses only (allowlist of role local parts, own domain only, nothing guessed), robots.txt and 1 request per second per host, private-host refusal on every request and redirect, per-project daily find cap, per-address and per-person windows, request cap, no bulk or list or export call (SDK, routes, static check), suppression list and bounce feedback (only for addresses the project checked), creator must be verified (email or phone) before the routes answer, no personal names in the input surface.

## Before it can go live (owner)

1. Apply `010_verify.sql` to the vibe-proxy database (`node store/migrate.js`), check the grants.
2. `flyctl secrets set MILLIONVERIFIER_API_KEY=... EXA_API_KEY=... -a <vibe-proxy app>` (adding new secrets only).
3. Set `VERIFY_ENABLED=true` on vibe-proxy, deploy from main, and watch `verify_config_warning`, the `[verify-spend]` log lines and `GET /admin/apps/<app>/verify`.
4. Set `VIBE_VERIFY_ENABLED=true` on the API (unlock sync) and, once the first end-to-end call works, on the worker (generator).
5. Run one live smoke call per provider (request shapes in `providers.js` follow the vendors' documented formats and have only been run against fakes).
6. Publish a page at the User-Agent URL (`crawler.js` `USER_AGENT`) that says what the crawler is and how to ask for removal; honour removal requests with `POST /admin/apps/:app/verify/suppress`.
7. Read the providers' resale terms (not read in the study).

## Rollback

`VERIFY_ENABLED` unset (routes 503, nothing else changes), or `VERIFY_KILL_SWITCH=on` (no provider calls, apps get `unknown`). The migration only adds tables.
