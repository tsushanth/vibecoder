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
| B1 | An anonymous buyer has no way to prove payment to the app. `checkout` works without sign-in, `orders` needs sign-in, and the rules told generated apps to "show a thank-you" when the address bar says `?vibe_pay=success`. Anyone can type that URL. | Fixed behind `PAY_VERIFY_ENABLED`: `POST /<app>/pay/confirm {sessionId}` and `vibe.pay.confirm()` |
| B2 | If the creator never set up the webhook, mistyped its signing secret, or the buyer lands before the webhook arrives, no order exists and nothing in the app can tell. | Fixed behind the same flag: `confirm` asks Stripe for that session with the creator's key and records the order exactly as the webhook would (idempotent) |
| B3 | A signed-in buyer whose session token has expired buys anonymously with no error, so "my purchases" is empty after they paid. | Fixed behind the same flag: a token that does not verify is refused with `401 session_expired` before anything is counted or any Stripe call is made; the SDK drops the dead token. A database error while checking is a `503`, and with no auth service configured the header is ignored |
| B4 | Generated-app rules and checks did not forbid trusting the address bar. | Fixed behind the worker's `PAY_HONEST_ENABLED` (rules, SDK block, PH13) |
| B5 | (review) `confirm` said `paid` forever once an order was recorded, through a refund, a dispute or a cancelled subscription. | Fixed behind the flag: every `confirm` asks Stripe for the session's current state (below) |
| B6 | (review) test-mode orders kept counting after the key moved to live. | Fixed behind the flag: the session id (`cs_test_` / `cs_live_`) must match the current key's mode, for `confirm` and for `orders()` |
| B7 | (review) random well-formed session ids could use up the app's Stripe lookup budget so a real buyer got 429. | Fixed behind the flag: see "Budgets" |

No defect was found in the signature verification (tolerance, `v0`/`v1`, rolled secrets, tampering), the Checkout Session request form (all six catalog currencies at the smallest allowed amount, one-time and subscription), idempotent order recording (eight parallel deliveries, retries, two apps with the same session id), the 5xx-then-retry path, or key hygiene (no response, log line or stored row holds the key or the signing secret) against the modelled rules.

### What `confirm` answers (flag on)

`confirm` always asks Stripe (`GET /v1/checkout/sessions/<id>?expand[]=payment_intent.latest_charge&expand[]=subscription`) with the creator's key, then answers from Stripe's current fields, cached per session for `PAY_STATE_CACHE_MS` (30 s, and never longer: a larger setting is lowered to 30 s) so a page that asks on every load does not call Stripe each time:

| Stripe says | Answer |
|---|---|
| paid, charge not refunded or disputed (subscription: `active` or `trialing`) | `{paid: true, state: 'paid', order}`; a partial refund adds `order.refundedCents` |
| charge fully refunded | `{paid: false, state: 'refunded'}` |
| charge disputed | `{paid: false, state: 'disputed'}` |
| subscription `past_due` / `canceled`, `unpaid`, `incomplete_expired`, `paused` | `{paid: false, state: 'past_due'}` / `'cancelled'` |
| not paid yet, `no_payment_required`, a delayed method still clearing | `{paid: false, state: 'pending'}` |
| session expired | `{paid: false, state: 'expired'}` |
| unknown id, another app's session, a session of the other key mode | `{paid: false, state: 'unknown'}` |
| Stripe cannot be asked (outage `502`, key refused `502 stripe_key_invalid`) or no key stored (`pending`) | never `paid` |

A refund therefore shows up within 30 seconds at most. The `orders` table and `vibe.pay.orders()` remain a **history of what was bought** (they still say `paid`); an app must use `confirm`, not `orders()`, to decide access. The webhook still records only the first successful payment: renewals and cancellations are read through `confirm`, not stored.

A restricted key needs read on Checkout Sessions, PaymentIntents, Charges and Subscriptions (the expansions) and write on Checkout Sessions (creating one). A key without those reads passes checkout and fails `confirm` with `502 stripe_key_invalid`.

### Budgets (flag on)

`confirm`: 120 per client per hour for every well-formed id; then the app's counter depends on the id: 1200 per app per hour for a session this app issued or already holds an order for, and a separate 300 per app per hour for any other well-formed id, so ids nobody issued never use up the budget a real buyer needs. Stripe lookups for a session this app issued (marked at checkout) or already holds an order for: 60 per session and 600 per app per hour; for any other well-formed id: 5 per client per hour and 20 per app per hour (so random ids cannot use up the budget a real buyer needs; a malformed id costs nothing). A client is the whole IPv4 address or the /64 of an IPv6 one. The SDK polls every 1.5 s for up to 15 s (60 s at most) and stops at once on any state except `pending`.

Findings that are real but **not fixed** here:

- A buyer can still pay on a device whose session was lost; an anonymous order is matched only by its session id (a bearer secret). The SDK removes `session_id` from the address bar after a paid confirm, but the id may already have been in history or a `Referer`. A leaked id lets its holder see that one order's item and amount (not the email) and unlock whatever the app unlocks; signed-in orders (`client_reference_id` set) are shown only to that user.
- The entitlement is checked in the visitor's browser. `paid: true` reaches client JavaScript, so it stops typed-URL freeloading and nothing more; generated apps have no server of their own. The rules tell the model never to call such content protected.
- The Checkout URL check accepts only `https://checkout.stripe.com/`. A Stripe account that uses a custom Checkout domain would get `stripe_bad_response` for every checkout.
- `confirm` is not metered in the usage rollup (no `pay_confirm` kind; adding one touches the shared usage kinds).
- `orderFromSession` does not compare amount, currency or item with the current catalog (the creator's own key is the trust root; a renamed item may confuse an app).
- Refunds, disputes and cancellations are not pushed to the app or stored; they are read when `confirm` is called.

## The flag

| Where | Flag | Effect |
|---|---|---|
| proxy (Fly) | `PAY_VERIFY_ENABLED=true` | `POST /<app>/pay/confirm`; stale-token refusal on checkout; mode-aware `orders()`; IPv6 /64 bucketing of the pay limits |
| proxy | `PAY_STATE_CACHE_MS` | how long `confirm` reuses Stripe's answer (default 30000; 0 turns the cache off; any larger value is lowered to 30000) |
| worker | `PAY_HONEST_ENABLED=true` | rules, SDK `vibe.pay.confirm`, static checks (needs `VIBE_PROXY_ENABLED=true`; turn the proxy flag on first) |
| worker | `PAY_HONEST_REPORT_ONLY=true` | with the flag above: rules on, checks run, findings only logged (`pay_honest_report`), never sent to the fix pass |

Off, `/<app>/pay/confirm` answers byte-for-byte what any unknown path answers (`404 {"error":"not_found"}`, same headers, also for an unknown app), and the worker's SDK is cut back to the exact bytes it had before (`worker/test/payhonest`, sha256 pinned).

## NOT proven until one live test-mode run with a real Stripe test key

Everything above ran against a fake. These are still unknown:

1. Stripe's real validation of our request on the live API: the `client_reference_id` character set (the fake allows letters, digits, `-` and `_`; our ids are UUIDs), `customer_email`, per-currency and per-account minimum amounts, whether the creator's account country can charge each of the six catalog currencies (INR in particular), and that `price_data` with `product_data` is accepted on the account's API version.
2. The real hosted checkout: the URL host (see custom Checkout domains above), the redirect back with the real `{CHECKOUT_SESSION_ID}` substitution, 3-D Secure, declined cards, wallets, and how the page behaves inside the app preview and the Android shells (their origins are not on the allowed list, so checkout from a packaged app answers `403 origin_not_allowed`).
3. Real webhook delivery: copying the signing secret from the Stripe dashboard, the endpoint URL being reachable over TLS, the event shape on the account's API version, real delivery delay relative to the redirect, and retry behaviour. The fake signs the way Stripe documents; it is not Stripe.
4. Hosting of any `successPath` other than `/` (single-file apps may not serve other paths).
5. The creator-facing key and webhook screens end to end.
6. Behaviour under real latency and concurrency.
7. That `fly-client-ip` on the real edge is the buyer's own address. If a CDN or shared proxy fronts the proxy, every buyer shares one address and the per-address limits (10 checkouts an hour, the confirm and sign-in code limits) would lock out real users. Check by calling from two networks and reading the address the limiter keys on.
8. Real `payment_status` values for 3-D Secure success, a delayed method, a 100% promo (if ever enabled) and a subscription with a trial; the real session JSON against the fake's shape (`livemode`, `customer_details.email`, metadata types, the account's API version, the expanded `latest_charge` and `subscription` fields); which restricted-key permissions `confirm` really needs.
9. A refunded test payment, a disputed one and a cancelled subscription: `confirm` should move to `refunded`, `disputed`, `cancelled` within the cache window.
10. A test-mode session used after switching the vault to a live key.
11. A real sign-in code email through the mail provider: delivery, spam placement, how the code shows in a notification.

### What the owner supplies for that run

- A Stripe **test mode** secret key (`sk_test_...`, or a restricted key with Checkout Sessions read and write plus PaymentIntents, Charges and Subscriptions read) for a throwaway account, pasted into the app's key screen. Never a live key.
- A test-mode webhook endpoint in that account pointing at `https://<proxy host>/<app>/pay/webhook` for `checkout.session.completed` and `checkout.session.async_payment_succeeded`, and its `whsec_...` signing secret.
- A test app with a catalog (one `payment` item, one `subscription` item), and `PAY_VERIFY_ENABLED=true` on a non-production proxy or on production for that one app only.
- Run: buy with `4242 4242 4242 4242`; a 3-D Secure card (`4000 0025 0000 3155`); a declined card (`4000 0000 0000 0002`); cancel from the checkout page; wait for the webhook, then confirm in the app; repeat with the webhook endpoint disabled to see `confirm` record the order itself; sign out in another tab before buying to see `session_expired`; refund the payment from the dashboard and call `confirm` again.
- Record: the Stripe request ids, the order rows, and any response from Stripe that the proxy turned into a `stripe_*` code.
