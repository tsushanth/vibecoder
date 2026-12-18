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
