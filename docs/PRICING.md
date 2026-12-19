# Pricing

Owner decision, 2026-12-16 (answer 89). Recorded only: **no billing change was made.**

## Free (now and after charging starts)

The free per-person limits stay fixed. They must not shrink.

- 30 builds a day per person.
- 50 changes per project.
- Everything else that is free today stays free.

These are `VIBEBUILD_FAIR_USE_DAILY_GENERATIONS` and `VIBEBUILD_FAIR_USE_TWEAKS_PER_PROJECT` in `backend/lib/allFree.js`. All-free mode
(`VIBEBUILD_ALL_FREE` unset) stays on.

The global daily spend ceiling in `backend/lib/costGuard.js` is a guard against runaway cost, not a pricing tool. It scales with active
creators, so it should not refuse normal use (see `docs/security-cost-guard.md`).

## Pro, $9.99 a month or $89.99 a year

Price set 2026-12-19 (owner: "your pick"): $9.99 a month, $89.99 a year, on Play and the web. Pro's paid feature is Autopilot only
(everything else stays free under all-free mode). The Play base plans still need their price changed and activating; see docs/DEPLOYED.md.

### Autopilot credits (owner, 2026-12-18)

"Keep autopilot free for existing users with caps", then "same free cap for new users too. we need to map the cost to credits and give
them fixed credits they can see", then "keep 250 for both plans". In force only while `AUTOPILOT_PRO_GATE` is on (lib/autopilot.js).

- 1 credit = $0.01 of our cost. Prices are fixed and shown before anything runs: a weekly idea 1 credit, approving it (one change) 3 credits,
  undo free. A failed change and an idea dropped by the safety rules cost nothing.
- Measured: idea mean $0.0057 (max $0.0060, claude-haiku-4-5); change mean $0.0119, p90 $0.0208, p95 $0.0274 (outcomes.jsonl, 659 changes,
  19 Nov to 18 Dec). Prices sit at or above p90.
- Every account: 20 credits a month (about 5 ideas approved). Pro (monthly and yearly): 250 credits a month. UTC month, no roll-over.
- Pro margin at full use, priced at p90: $2.50 against $8.49 kept from $9.99 after Google's 15% = 29%; yearly ($6.37 a month kept) = 39%.
  At measured mean cost about $1.10: 13% and 17%.

### Daily change limit (owner, 2026-12-18): an exception to "free limits must not shrink"

150 changes per account per UTC day (`COST_USER_TWEAK_PER_DAY`, lib/costGuard.js), next to the hourly 60. The refusal says it resets at
midnight UTC and mentions no paywall. Same day: `VIBEBUILD_DAILY_BUDGET_USD=9` on vibecoder-api and `PLATFORM_AI_DAILY_MICROS=2000000` on
vibe-proxy (set by the coordinating session; see docs/DEPLOYED.md).

### Monthly loss budget (owner, 2026-12-18)

VibeBuild's hard loss budget is **$500 a month** (UTC calendar month; `VIBEBUILD_MONTHLY_BUDGET_USD`, lib/costGuard.js). The owner gets
an alert at **50% ($250)** and at **80% ($400)** of month-to-date AI spend, once each per month, through the cost guard's usual alert channel
(`capacity:vibebuild_month_budget_50pct` / `_80pct`, the failure reporter's deduped email). The check runs every 10 minutes on the server.

- What it counts: the cost guard's booked spend (`vibebuild_spend_daily.booked_micro`), the same ledger as the daily ceiling. It does not
  count AI inside published apps (`vibe.ai` through vibe-proxy, capped separately by `PLATFORM_AI_DAILY_MICROS`) or fixed hosting.
- It only alerts; the daily ceiling is what refuses. With `VIBEBUILD_DAILY_BUDGET_USD=9`, a month books at most about $279, so the 80%
  alert cannot fire unless that ceiling is raised.

### When the cost ledger cannot be read: fail closed (owner, 2026-12-18)

If the cost guard cannot reach its database, new AI work (builds, retries, changes, undo, plans, ideas, Autopilot: every priced kind) is refused with a 503
"temporarily unavailable, please try again in a few minutes" and the owner is alerted (`capacity:vibebuild_budget_store_closed`, at most once
per 10 minutes per machine). Work already running continues. APK export, save and fork cost no AI money and are not stopped by this.
Rollback to the old fail-open behaviour: `flyctl secrets set VIBEBUILD_BUDGET_FAIL_OPEN=true -a vibecoder-api` (a new secret; unset it to
return to fail closed).

Pro will cover:

- **Autopilot** (an app that improves itself towards a goal; not built yet).
- **AI inside apps** (`vibe.ai`) beyond a small free amount.
- **Custom domain.**
- **APK export.**

Pro does not take away anything from the free tier above.

## When charging starts

Charging switches on **only when Autopilot ships**. Until then nobody is charged and no paywall or upgrade prompt is shown.

When it switches on, these still need deciding and building: the size of the free `vibe.ai` amount, what existing APK and custom-domain users
keep, and how the 57 free "winback" Pro grants and the one paying web subscriber are handled.

## Costs this is based on

Measured on 2026-12-16 (30 days to 15 Dec): model cost about $0.010 per build and $0.011 per change, about $0.37 a day in
total (about $11 a month) with about 6 creators a day; fixed hosting about $40 to 50 a month. Hosting a published app costs about nothing.
