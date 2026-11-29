# Honest payments in generated apps (flag `PAY_HONEST_ENABLED`, off by default)

## The problem

The platform can really run one payment: Stripe Checkout through `vibe.pay`, in `usd eur gbp cad aud inr`, on the creator's own Stripe account. A prompt can ask for much more: Pix, UPI, QRIS, M-Pesa, GCash, bank transfer, a card in another currency. A generated page can neither take nor confirm those, yet models answer with a payment pop-up that ends in "payment successful". That is a false statement to the buyer and to the shop.

## What the flag does (worker, direct generation path only, needs `VIBE_PROXY_ENABLED=true`)

Two modes. **Enforcing** (`PAY_HONEST_ENABLED=true`): findings go through the generator's one fix pass; if only honest-payments findings remain, the draft is **delivered anyway with a warning** (logged as `pay_honest_warning` with the ids; the safety scan still runs), so these advisory checks can never fail a build, and for an edit only the files the model changed are judged (a saved app is never blocked for what it already had). **Report-only** (`PAY_HONEST_ENABLED=true` plus `PAY_HONEST_REPORT_ONLY=true`): the rules are taught and the checks run, but findings are only logged (`pay_honest_report`); use it first on real traffic to measure the false-positive rate before enforcing.

1. **Rules** (`PAY_HONEST_RULES`, appended after the other rules): never build a payment screen for a method the platform cannot run; build a plain block of payment instructions instead:

   ```html
   <section data-pay-instructions>
     <h2>How to pay</h2>
     <p>Method: Pix</p>
     <p data-pay-detail>Key: (the detail the creator wrote)</p>
     <p data-pay-proof>Pay first, then send the proof of payment to the shop. Your order stays "awaiting payment" until the shop confirms it.</p>
   </section>
   ```

   Use only payment details the creator wrote, never invent one, status is "awaiting payment" and never "paid", and for Stripe call `vibe.pay.confirm()` and thank only when `paid` is true.
2. **Static checks** (`lib/payhonest.js`, fed into the generator's existing fix pass). Every problem starts with its id and never echoes what it found. Each pattern is bounded or a plain scan and a file is cut at 200,000 characters (600,000 across files), so a megabyte of hostile text costs 5 to 40 ms (`test/payhonest/redos.test.mjs`); the shared `CARD_INPUT` and svg patterns in `packchecks.js` and `paynotify.js` were bounded for the same reason (one megabyte of `<input ` took 98 s before).

   A finding fires only when the page implements the faked rail: a pay button or a pay function (a "pay action"), a payment method offered to the buyer ("pay with Pix", a Pix button, a "payment methods" list), a card-number or `cvv` field (an `expiry` field alone is not a card form), or a destination written in a payment context. Pantry apps, loan and mortgage "payment simulators", cash-on-delivery text, bill and invoice trackers ("mark paid"), explainers about Pix or UPI and games that spend coins are negative fixtures (`test/payhonest/falsepositives.test.mjs`). The "payment success" exemption needs `vibe.pay.confirm()` to be called and its result's `.paid` read, in the same file as the message; one stray `confirm` call elsewhere does not switch PH01 and PH13 off for the app.
3. **SDK**: `vibe.pay.confirm` is included in the SDK the app ships with (cut out when the flag is off; `lib/sdkflags.js`).

Reused from the merged pack checks (`lib/packchecks.js` exports its patterns as `SHARED`): the simulation words, payment-claim, card-input and QR patterns. The pack checks themselves are unchanged and run under their own flag.

## Finding ids

| Id | Finding |
|---|---|
| PH01 | a payment success / received message the page cannot know to be true (not when it is a promise: "will be confirmed once ...") |
| PH02 | a simulated or fake payment screen or message, on a page with a pay button |
| PH03 | a timer that turns a payment into a success (a timer that only moves an order along, "order confirmed" with payment on delivery, is not it) |
| PH04 | a random approved / declined payment outcome (a game that spends its own coins is not it) |
| PH05 | a pay handler (a function named pay, pagar, checkout, ...) that sets the order to paid itself; "mark paid" is not it, and neither is a handler named for a bill, rent, loan or invoice on a page that takes no buyer's money (no amount, card, payment method, rail or checkout), or a game that spends its own coins |
| PH06 | a card number or `cvv`/`cvc` input (an attribute that is only a note, a hint or a help text about one, or a long sentence in a placeholder, is not it) |
| PH07 | a drawn or generated QR code for a payment |
| PH08 | a local payment method is offered with no payment-instructions block |
| PH09 | payment instructions without the "pay, then send proof" step |
| PH10 | a payment destination (UPI id or link, Pix payload or key, valid IBAN or CLABE, paybill or till number, account number) the creator never wrote |
| PH11 | "pay by card" offered with no `vibe.pay` checkout behind it |
| PH12 | a payment SDK, publishable key or secret key in the page |
| PH13 | the address bar (`?vibe_pay=success`) treated as proof of payment |

PH10 compares against what the creator wrote (the prompt; for an edit also the earlier version of the app), ignoring spaces, case and punctuation. The id list is `PAY_HONEST_FINDINGS` in `lib/payhonest.js`; a test requires a fixture for every id.

## Why `hooks-pay.js` is not wired

`worker/assets/hooks-pay.js` (UPI link, Pix payload, bank block) takes the payee (`key`, `vpa`, `account`) from the page's own code. The model writes that code, so it could pass an invented destination and the helper would build a valid-looking payment for a stranger. There is no platform-owned place that holds the shop owner's payment details (nothing writes `pack.config.js`, and the owner has no settings step), there is no QR encoder, and acceptance of the payloads by real bank or UPI apps was never verified. Wiring it safely needs the owner's details to come from platform config, as the WhatsApp number does. Until then a plain instruction block that repeats what the creator typed is the honest option, with PH10 as the guard.

## Limits (these are scanners, not parsers)

- False negatives by design: "Order paid", "Payment accepted", "You have paid", a message built from split strings, a homoglyph spelling and "Your Pix has arrived" are not caught.
- Heuristics: PH01 and PH05 judge a window of text; the exemptions above (bill-style handler names, game words, order-step timers, note-like attribute names) are evadable by naming, which is acceptable for an advisory warning but means a fake flow written in that shape can pass; a sentence in a language not covered (Arabic, Hindi, Turkish are only partly covered) can slip through; a page can build a message at run time.
- PH08 triggers on a rail name within 80 characters of a payment word; a loan simulator that lists Pix is left alone.
- The static checks run in the direct generation path only (like the pack hooks): builds through the Claude CLI path get neither rules nor checks.
- The instructions block needs the "pay, then send proof" wording to be in the right language; the check only requires that the proof element has text.
- Nothing verifies that the creator's details are correct; the page shows them as written.

## Order of turning on

1. Proxy: `PAY_VERIFY_ENABLED=true` (otherwise `vibe.pay.confirm` answers 404 and apps say the shop will confirm the payment).
2. Worker: `PAY_HONEST_ENABLED=true` with `PAY_HONEST_REPORT_ONLY=true` on real traffic first, read the `pay_honest_report` ids, then remove the report-only flag.

The rules also tell the model that `confirm` answers the current state (a refund or a cancelled subscription turns `paid` back to false), to ask again whenever a screen must know, and never to call the check protection. The base vibe.pay rule that said to thank the buyer from the address bar is replaced when the flag is on.

Tests: `cd worker && node --test test/payhonest/ test/packs/ test/vibe/`.
