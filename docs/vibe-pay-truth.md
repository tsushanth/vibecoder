# vibe.pay: the truth harness, what it found, and what it cannot prove

Status: harness and fixes built and tested, fixes **off by default** (`PAY_VERIFY_ENABLED` on the proxy, exactly `true`). With it off, the proxy answers every request exactly as before.

## What the harness is

`platform/pay/test/truth-harness.test.mjs` runs the whole money path in Stripe test mode with no network and no real key:

```
real browser SDK (worker/assets/vibe.js in a vm)
   -> real proxy over HTTP -> real Postgres (secret vault, orders, limiter)
   -> strict fake Stripe (platform/pay/test/fakeStripe.mjs)
fake Stripe also signs the webhook ("t=,v1=,v0=", a fresh signature on every delivery attempt, two v1 values during a secret roll)
```

Two proxies run on one database: one with the flag off (today's behaviour) and one with it on. `cd platform && node --test --test-concurrency=1 --test-force-exit pay/test/truth-harness.test.mjs` (needs a local Postgres; the tests skip without one).

The fake is strict on purpose: it rejects what Stripe's documented rules reject (unknown parameter, missing line item fields, unparseable `success_url`, a currency or amount below the minimum charge, `recurring` on a one-time item, a subscription with no interval, over-long `client_reference_id` or metadata) so a request our code builds wrongly fails here. It is written from Stripe's published behaviour, not from our own code.

## What it found in vibe.pay

| # | Finding | Status |
|---|---|---|
| B1 | An anonymous buyer has no way to prove payment to the app. `checkout` works without sign-in, `orders` needs sign-in, and the rules told generated apps to "show a thank-you" when the address bar says `?vibe_pay=success`. Anyone can type that URL, so a page that unlocks anything on it is unlocked for free. | Fixed behind `PAY_VERIFY_ENABLED`: `POST /<app>/pay/confirm {sessionId}` and `vibe.pay.confirm()` |
| B2 | If the creator never set up the webhook, mistyped its signing secret, or the buyer lands before the webhook arrives, no order exists and nothing in the app can tell. | Fixed behind the same flag: `confirm` looks in `orders` first, then asks Stripe for that session with the creator's key and records the order exactly as the webhook would (idempotent, so the late webhook is a duplicate) |
| B3 | A signed-in buyer whose session token has expired buys anonymously with no error, so the order is never attached to them and "my purchases" is empty after they paid. | Fixed behind the same flag: a bearer that does not verify is refused with `401 session_expired` before any Stripe call; no token still works anonymously |
| B4 | Generated-app rules and checks did not forbid trusting the address bar. | Fixed behind the worker's `PAY_HONEST_ENABLED` (rules, SDK block, finding PH13; see `docs/honest-payments.md`) |

No defect was found in the signature verification (tolerance, `v0`/`v1`, rolled secrets, tampering), the Checkout Session request form (all six catalog currencies at the smallest allowed amount, one-time and subscription), idempotent order recording (eight parallel deliveries, retries, two apps with the same session id), the 5xx-then-retry path (a database failure answers 500 so Stripe retries and the retry records exactly one order), or key hygiene (no response, log line or stored row holds the key or the signing secret) against the modelled rules.

Findings that are real but **not fixed** here (each needs a decision or a schema change):

- Orders only ever say `paid`. Refunds, disputes, subscription renewals, failed renewals and cancellations are not tracked, so an app that grants access from `orders()` or `confirm()` keeps granting it after a refund or a cancelled subscription. The `orders.status` check allows only `paid`; fixing it needs a migration and handlers for `charge.refunded`, `invoice.paid`, `invoice.payment_failed` and `customer.subscription.deleted`. Until then an app should treat a subscription order as "paid once", not "active".
- The Checkout URL check accepts only `https://checkout.stripe.com/`. A Stripe account that uses a custom Checkout domain would get `stripe_bad_response` for every checkout (SDK and server both check the host).
- `confirm` needs read access to Checkout Sessions on the creator's key. A restricted key with write-only permission passes checkout and fails confirm with `502 stripe_key_invalid`.
- `confirm` is not metered in the usage rollup (no `pay_confirm` kind; adding one touches the shared usage kinds).
- A buyer who pays on a device whose session was lost can still be matched only by the session id in the URL; a leaked URL lets whoever holds it see that one order's item and amount (not the email), and unlock whatever the app unlocks. Signed-in orders (`client_reference_id` set) are shown only to that user.

## The flag

| Where | Flag | Effect on |
|---|---|---|
| proxy (Fly) | `PAY_VERIFY_ENABLED=true` | `POST /<app>/pay/confirm`; stale-token refusal on checkout |
| worker | `PAY_HONEST_ENABLED=true` | rules, SDK `vibe.pay.confirm`, static checks (needs `VIBE_PROXY_ENABLED=true`; turn the proxy flag on first) |

Off, `/<app>/pay/confirm` answers byte-for-byte what any unknown path answers (`404 {"error":"not_found"}`, same headers), and the worker's SDK is cut back to the exact bytes it had before (`worker/test/payhonest`, sha256 pinned).

`confirm` limits: 120 per IP per hour and 1200 per app per hour; at most 12 Stripe lookups per session per hour and 300 per app per hour. The SDK polls every 1.5 s for up to 15 s by default (60 s at most).

## NOT proven until one live test-mode run with a real Stripe test key

Everything above ran against a fake. These are still unknown:

1. Stripe's real validation of our request on the live API: the `client_reference_id` character set (the fake allows letters, digits, `-` and `_`; our ids are UUIDs), `customer_email`, per-currency and per-account minimum amounts, whether the creator's account country can charge each of the six catalog currencies (INR in particular), and that `price_data` with `product_data` is accepted on the account's API version.
2. The real hosted checkout: the URL host (see custom Checkout domains above), the redirect back with the real `{CHECKOUT_SESSION_ID}` substitution, 3-D Secure, declined cards, wallets, and how the page behaves inside the app preview and the Android shells (their origins are not on the allowed list, so checkout from a packaged app answers `403 origin_not_allowed`).
3. Real webhook delivery: copying the signing secret from the Stripe dashboard, the endpoint URL being reachable over TLS, the event shape on the account's API version, real delivery delay relative to the redirect, and retry behaviour. The fake signs the way Stripe documents; it is not Stripe.
4. Hosting of any `successPath` other than `/` (single-file apps may not serve other paths).
5. The creator-facing key and webhook screens end to end.
6. Behaviour under real latency and concurrency.

### What the owner supplies for that run

- A Stripe **test mode** secret key (`sk_test_...`, or a restricted key with Checkout Sessions read and write) for a throwaway account, pasted into the app's key screen. Never a live key.
- A test-mode webhook endpoint in that account pointing at `https://<proxy host>/<app>/pay/webhook` for `checkout.session.completed` and `checkout.session.async_payment_succeeded`, and its `whsec_...` signing secret.
- A test app with a catalog (one `payment` item, one `subscription` item), and `PAY_VERIFY_ENABLED=true` on a non-production proxy or on production for that one app only.
- Run: buy with `4242 4242 4242 4242`; a 3-D Secure card (`4000 0025 0000 3155`); a declined card (`4000 0000 0000 0002`); cancel from the checkout page; wait for the webhook, then confirm in the app; repeat with the webhook endpoint disabled to see `confirm` record the order itself; sign out in another tab before buying to see `session_expired`.
- Record: the Stripe request ids, the order rows, and any response from Stripe that the proxy turned into a `stripe_*` code.
