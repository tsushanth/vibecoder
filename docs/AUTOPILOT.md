# Autopilot v1: design

Status: v1 BEING BUILT (owner said yes 2026-12-16). Backend slice 1 (data model, API, weekly proposer, approve/skip/undo, measurement, owner's log) in `backend/lib/autopilot.js`,
`backend/routes/autopilot.routes.js`, migration `20261218000000_autopilot.sql`; behind `AUTOPILOT_ENABLED` (off / `allowlist` with `AUTOPILOT_ALLOWLIST` / `true`).
Pro gate: `AUTOPILOT_PRO_GATE=true` (OFF: v1 ships free for everyone while charging is off). No automatic mode in v1.
Gate details (2026-12-19): with `AUTOPILOT_PRO_GATE=true`, switching on, new weekly proposals and approving a proposal made after
`AUTOPILOT_GATE_START` need Pro (the stored paid plan, `user_subscriptions` tier pro/team, written by the Stripe and RevenueCat webhooks).
An app whose setting was made and on before `AUTOPILOT_GATE_START` keeps Autopilot for `AUTOPILOT_GRANDFATHER_DAYS` (default 14) after
it. Never gated: undo, skip, measuring, history. A paused app keeps its setting; the card shows `paused`, `grandfathered_until`,
`pro_gate`. Gate hits are the `autopilot_gate_hit` event. Win-back offer `winback14`: `GET /api/offers/winback` (lib/winbackOffer.js),
eligible only while the gate is on. Checkout for `feature: 'autopilot'` opens only while the gate is on (lib/autopilotCheckout.js).
Was: DESIGN ONLY. Owner decision 2026-12-16 (answer 90): Autopilot v1 has the creator approve each change.
Pricing (docs/PRICING.md, answer 89): Autopilot is a Pro feature ($9.99 a month), and charging starts only when Autopilot ships.
Phase 2 (PRs #399, #400, #402, #403, #407, #409) built the measurement this design reads.

## What it is

Once a week, for an app whose creator switched Autopilot on, VibeBuild proposes ONE change to the app that should move ONE goal metric,
with a one-sentence reason. The creator approves or skips it. An approved change is made as a normal change (a new version, published).
Seven days later the creator sees the goal metric for the week before and the week after, and can undo the change with one tap.

It is a loop around pieces that exist: the change pipeline (`POST /api/projects/:id/tweak`), versions and revert
(`GET /api/projects/:id/versions`, `POST /api/projects/:id/revert/:sha`), the per-app analytics (`GET /api/projects/:id/analytics`, #403/#409),
the notification job (`backend/scripts/next-step-notify.mjs`, #399/#401), the cost guard (`backend/lib/costGuard.js`) and the
tailored-suggestion call (`backend/lib/tailoredNextSteps.js`, #402).

## Goals a creator can pick

One goal per app at a time. Each maps to a metric that already exists after phase 2:

| Goal (creator words) | Metric | Source |
|---|---|---|
| More visitors | unique visitors per 7 days | `vibebuild_app_traffic_daily` / `vibebuild_app_visitors` (#403) |
| More sign-ups | new app accounts per 7 days | `platform.end_users.created_at` (via `vibebuild_app_analytics`) |
| More returning visitors | visitors seen on an earlier day, per 7 days | `vibebuild_app_visitors.first_day < last_day` (#403) |

"Sign-ups" is offered only for apps that have `vibe.auth` (an app database with sign-in). For exported APKs, "returning" can also read
active installs (`vibebuild_app_installs`, #409); v1 shows it but does not optimise for it.

Not in v1: revenue (no app has ever taken a real order: see the Stripe notes in docs/DEPLOYED.md), custom events as goals (the
`vibeTrack` call exists, but generated apps do not call it until the build prompt is patched), and more than one goal.

## The weekly loop

1. **Pick (Monday, creator's local morning, from the notification job's hourly sweep).** For each app with Autopilot on and no open proposal:
   - Read the last 14 days of the goal metric, the app's prompt, its current files (cut as in #402) and the previous proposals and
     outcomes for this app (so it never re-proposes a reverted idea).
   - One model call (the #402 call shape, larger context) returns ONE proposal: a change request in the creator's language (the exact
     text the tweak endpoint will receive), a one-sentence reason tied to the goal ("Visitors who arrive from WhatsApp leave in seconds:
     a clear first screen with one button should keep more of them"), and a risk tag (copy, layout, feature).
   - Hard rules on the proposal, checked in code, not only in the prompt: no payments, no sign-in changes, no removing features, no
     third-party connectors, no external links or scripts, no data deletion, no schema change that drops a column. A proposal that fails
     is dropped and the week is skipped (logged), never retried with a second paid call.
2. **Ask.** Push (Android) or email with the proposal and reason, and an "Autopilot" card on the project page (web and Android) with
   Approve and Skip. Nothing changes until Approve. A proposal expires after 7 days.
3. **Make.** Approve calls the existing tweak path with the proposal text, under the creator's own account and limits (it counts as one
   of their 50 changes). The worker's checks and repair apply as for any change. On success the new version is published if the app was
   published; the version sha and the metric baseline (the 7 days before approval) are stored with the proposal. On failure the creator
   is told and nothing is published.
4. **Measure (7 days after the new version went live).** Read the goal metric for the 7 days after and compare with the stored 7 days
   before. Show both numbers and the difference on the card and in the next weekly message, with the honest label from "Minimum data"
   below. Then the next proposal can be made.

The loop never runs two experiments on one app at once, and a manual change by the creator during the 7 days is shown on the card
("you changed the app on day 3, so the comparison mixes both changes").

## One-tap revert

The card keeps an "Undo this change" button for 30 days. It calls `POST /api/projects/:id/revert/:sha` with the version before the
Autopilot change and republishes. If the creator made later changes, the button explains that undoing also removes those, and offers
to open the version list instead. A revert marks the proposal `reverted`, and the idea is never proposed again for that app.

## Fully automatic mode

Off by default. The creator can switch it on only when BOTH hold:
- the app had at least **50 visits a week** (counter `vibebuild_app_visits`) in each of the last 2 full weeks, and
- the creator approved at least 3 Autopilot proposals on this app without reverting one.

In automatic mode the change is made without asking, but only for proposals tagged `copy` or `layout` (never `feature`), the creator
is told after the fact with the Undo button, and VibeBuild reverts on its own if the goal metric drops by more than 30% over the next
7 days while visits stay at 50+. It switches itself back to "ask first" when weekly visits fall under 50 or after any revert.

Reality check (read-only production query, 2026-12-16): in the last 30 days 47 apps got any visit; the best single app-week had 12 visits;
**no app reached 50 visits in a week.** So automatic mode would apply to zero apps today. That is intended: below that traffic a
before/after comparison is mostly noise, and changing someone's app on noise is worse than not changing it.

## Minimum data

- **To switch Autopilot on:** the app is published, and the creator is on Pro (see Cost).
- **To propose at all:** the app had at least 1 visit (or, for the sign-ups goal, the app has sign-in) in the last 14 days. An app with
  no traffic gets the first-visitor kit prompt (#400) instead of a proposal: the problem there is distribution, not the app.
- **To show a before/after number as a result:** at least **20 unique visitors in each of the two weeks**. Below that, the card shows
  the two numbers with "Too few visitors to tell if this helped", never "+50%". At 20 to 49 it says "Early sign: ...". From 50 per week
  it shows the change plainly. These thresholds are deliberately simple; there is no significance test in v1.
- **Stored per proposal:** project id, goal, proposal text, reason, risk tag, status (proposed, approved, skipped, expired, made, failed,
  reverted), version sha before and after, metric window before and after (two numbers each), timestamps. No visitor-level data:
  only the daily rollups from #403/#409 are read.

## Cost per run

Per app per week, at the costs measured on 2026-12-16:
- Proposal: one small model call with the app's code, about **$0.004 to $0.01** (the #402 call is booked at $0.004 with 9,000 characters
  of code; the proposal call carries more history).
- The change itself, only when approved: mean **$0.011**, p95 $0.024 (measured changes, 1 to 15 Dec, `costGuard.js`).
- Measurement and messages: database reads and one email or push, about $0.
- Total: about **$0.02 a week per app, $0.10 a month**, p95 about $0.15 a month. Against Pro at $9.99 this is about 1%. Even 10 apps per Pro
  creator stays near $1 a month.

Pro-only, per the pricing decision: the switch is shown to everyone, but turning it on needs Pro. Because charging switches on only when
Autopilot ships, shipping Autopilot is the moment the Stripe subscription flow (STRIPE_PRO_PRICE_ID, set) and the mobile entitlement
(RevenueCat) must be on; the open pricing items in docs/PRICING.md (free `vibe.ai` amount, existing APK and custom-domain users, the 57
winback grants) must be decided before that day. The proposal call is booked through the cost guard as its own kind (`autopilot`) so a
runaway cannot pass the daily ceiling.

## Effort estimate

| Piece | Work | Days |
|---|---|---|
| Table `vibebuild_autopilot_proposals` + migration, goal setting per app (API) | backend | 0.5 |
| Proposal call (prompt, rules check in code, cost-guard kind, fakes for tests) | backend | 1.5 |
| Weekly pick + ask + measure in the notification job's sweep (#401), with policy tests | backend | 1.5 |
| Approve / skip / undo endpoints wired to tweak and revert, outcome recording | backend | 1 |
| Autopilot card on the project page: goal picker, proposal, approve/skip, before/after, undo (web, 12 languages) | web | 1.5 |
| Same card on Android (74 languages), push type for proposals | Android | 2 |
| Pro gate (web Stripe and RevenueCat) and switching charging on per PRICING.md | both | 1 to 2 (plus owner decisions) |
| Automatic mode (eligibility, auto-revert) | backend | 1 |
| Owner approval of message wording, end-to-end test on a test app, docs | all | 1 |

Total: about **11 to 13 working days** for v1 with automatic mode, about 9 to 10 without it. Automatic mode can ship later, since no app
qualifies today.

## Open questions for the owner

- Proposal wording and notification text need approval (as for the next-step and weekly-visitor messages).
- Whether a skipped proposal should still count as "this week's" proposal (this design: yes, one per week).
- Whether Autopilot may propose changes to apps that are not published (this design: no).
