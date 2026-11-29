# Honest payments in generated apps (flag `PAY_HONEST_ENABLED`, off by default)

## The problem

The platform can really run one payment: Stripe Checkout through `vibe.pay`, in `usd eur gbp cad aud inr`, on the creator's own Stripe account. A prompt can ask for much more: Pix, UPI, QRIS, M-Pesa, GCash, bank transfer, a card in another currency. A generated page can neither take nor confirm those, yet models answer with a payment pop-up that ends in "payment successful". That is a false statement to the buyer and to the shop.

## What the flag does (worker, direct generation path only, needs `VIBE_PROXY_ENABLED=true`)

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
2. **Static checks** (`lib/payhonest.js`, fed into the generator's existing fix pass). Every problem starts with its id and never echoes what it found.
3. **SDK**: `vibe.pay.confirm` is included in the SDK the app ships with (cut out when the flag is off; `lib/sdkflags.js`).

Reused from the merged pack checks (`lib/packchecks.js` exports its patterns as `SHARED`): the simulation words, payment-claim, card-input and QR patterns. The pack checks themselves are unchanged and run under their own flag.

## Finding ids

| Id | Finding |
|---|---|
| PH01 | a payment success / received message the page cannot know to be true (not when it is a promise: "will be confirmed once ...") |
| PH02 | a simulated or fake payment screen or message |
| PH03 | a timer that turns a payment into a success |
| PH04 | a random approved / declined payment outcome |
| PH05 | the page marks an order as paid by itself (not near owner/admin wording) |
| PH06 | a card number, expiry or security-code input |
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

- Heuristics: PH01 and PH05 judge a window of text; a sentence in a language not covered (Arabic, Hindi, Turkish are only partly covered) can slip through; a page can build a message at run time.
- PH08 triggers on a rail name within 80 characters of a payment word; a loan simulator that lists Pix is left alone.
- The static checks run in the direct generation path only (like the pack hooks): builds through the Claude CLI path get neither rules nor checks.
- The instructions block needs the "pay, then send proof" wording to be in the right language; the check only requires that the proof element has text.
- Nothing verifies that the creator's details are correct; the page shows them as written.

## Order of turning on

1. Proxy: `PAY_VERIFY_ENABLED=true` (otherwise `vibe.pay.confirm` answers 404 and apps say the shop will confirm the payment).
2. Worker: `PAY_HONEST_ENABLED=true`.

Tests: `cd worker && node --test test/payhonest/ test/packs/ test/vibe/`.
