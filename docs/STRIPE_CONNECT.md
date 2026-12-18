# Connect with Stripe (creators' apps)

Creators connect their own Stripe account with one button on the app page (web and Android). VibeBuild keeps only the connected
account id. Checkout in generated apps runs on that account with the platform key (`Stripe-Account` header, direct charges), and
all connected accounts' events come through ONE platform Connect webhook on vibe-proxy. Nobody has to paste a secret key or set
up a webhook any more. The old manual path (creator pastes `STRIPE_SECRET_KEY` and `STRIPE_WEBHOOK_SECRET` under App keys) keeps
working for anyone who already uses it (nobody did as of 16 Dec 2026), but it is no longer offered once Connect is on.

**It ships switched off.** Nothing changes for creators until both apps have `STRIPE_CONNECT_ENABLED=true` (step 6).

## Design

- **Standard accounts, direct charges.** The creator gets a full Stripe account and dashboard, and handles their own refunds and
  disputes. Stripe, not VibeBuild, carries negative-balance risk. Express would make the platform liable for losses and costs the
  platform per active account each month, which a platform that takes no fee should not take on.
- **Onboarding is a Stripe-hosted Account Link** (`accounts.create type=standard` + `accountLinks.create`). This needs no OAuth
  client id and no registered redirect URI. Stripe sends the creator back to
  `https://vibecoder-api.fly.dev/api/stripe-connect/return/<project>`, which redirects to the web project page or shows "go back
  to the app" on Android. That route changes nothing; the next read of the app's keys refreshes the status from Stripe.
- **Storage:** `platform.stripe_connections` (proxy database, migration `011_stripe_connect.sql`): app id, `acct_...` id, livemode,
  charges_enabled, details_submitted. It is written for the project app and each subdomain app, and copied to new subdomain apps
  together with the keys when an app is published. No creator key is stored.
- **Checkout** (`platform/pay/service.js`): Connect first (account must have charges enabled, and test/live must match the platform
  key), then the creator's own key, else `424 stripe_key_missing` as before.
- **Webhook** (`POST https://vibe-proxy.vibebuild.cc/stripe/connect/webhook`, `platform/pay/connect.js`): verified with
  `STRIPE_CONNECT_WEBHOOK_SECRET`. The Stripe account is shared with other products, so every event that does not belong to
  VibeBuild is answered 200 and ignored: events without `account` (the platform's own), accounts VibeBuild has not connected,
  sessions without VibeBuild metadata, or a session whose account is not the one that app is connected to now.
  Handled: `checkout.session.completed` and `checkout.session.async_payment_succeeded` (one order per session),
  `account.updated` (status), `account.application.deauthorized` (removes the account from every app).
- **Disconnect** (creator taps Disconnect): VibeBuild removes the connection from every app of the project. With
  `STRIPE_CONNECT_CLIENT_ID` set it also revokes VibeBuild's access in Stripe (`oauth.deauthorize`); without it, the creator can
  remove VibeBuild in their Stripe dashboard, which sends `account.application.deauthorized`.
- **Fee:** `STRIPE_CONNECT_FEE_BPS` on vibe-proxy, basis points of each Connect sale, default 0 (no fee fields are sent at all).
  250 would be 2.5%: `application_fee_amount` for one-off payments, `application_fee_percent` for subscriptions.

## Owner steps (Stripe dashboard, LIVE mode, account "kreative koala llc")

1. **Turn on Connect.** Dashboard → **Connect** → *Get started*. Choose that you are building a **platform** where sellers get
   paid directly, with **Standard** accounts (the creator gets the full Stripe dashboard). Finish the **platform profile**
   (Settings → Connect → Platform profile). Stripe will not create live connected accounts until this is done. In test mode it
   already works: the test-mode run below created Standard accounts.
2. **Branding.** Settings → Connect → **Branding**: business name `VibeBuild`, the VibeBuild icon, brand colour. Creators see
   this on Stripe's onboarding pages.
3. **Redirect URL.** Not needed for the Account Link flow. Only if you also want Disconnect to revoke access in Stripe (optional
   step 7): Settings → Connect → **Onboarding options → OAuth**, turn OAuth on for Standard accounts, add the redirect URI
   `https://vibecoder-api.fly.dev/api/stripe-connect/return`, and copy the **live client ID** (`ca_...`).
4. **The platform key's permissions.** The existing platform key (`STRIPE_SECRET_KEY` on vibecoder-api) is a **restricted** live
   key (`rk_live_...`). On 16 Dec it was also copied, unchanged, to vibe-proxy as a new staged secret `STRIPE_SECRET_KEY`, so
   both apps use the same key. In Developers → API keys, edit that restricted key (editing keeps the same key value) and make
   sure it has: **Connect → Accounts: Write**, **Account Links: Write**, **Checkout Sessions: Write**, and, only if you do step 7,
   **OAuth: Write**. Without these, "Connect with Stripe" answers "Something went wrong" (`stripe_unavailable`) and nothing else
   breaks.
5. **Connect webhook endpoint.** Developers → Webhooks → **Add endpoint**:
   - Listen to: **Events on Connected accounts**
   - Endpoint URL: `https://vibe-proxy.vibebuild.cc/stripe/connect/webhook`
   - Events: `checkout.session.completed`, `checkout.session.async_payment_succeeded`, `account.updated`,
     `account.application.deauthorized`
   - Save, then reveal the **Signing secret** (`whsec_...`) and set it:
     ```bash
     flyctl secrets set -a vibe-proxy STRIPE_CONNECT_WEBHOOK_SECRET=whsec_...
     ```
6. **Go live: the switch.** Proxy first (checkout and webhook ready), then the API (which shows the button):
   ```bash
   flyctl secrets set -a vibe-proxy STRIPE_CONNECT_ENABLED=true
   flyctl secrets set -a vibecoder-api STRIPE_CONNECT_ENABLED=true
   ```
   Each `secrets set` restarts that app's machines (about a minute). To switch it off again, set both to `false`; connections
   stay stored and are used again when it is switched back on.
7. **Optional:** `flyctl secrets set -a vibecoder-api STRIPE_CONNECT_CLIENT_ID=ca_...` (from step 3) so that Disconnect also
   revokes access in Stripe. **Later:** `flyctl secrets set -a vibe-proxy STRIPE_CONNECT_FEE_BPS=250` for a 2.5% platform fee.
8. **First live check.** On one of your own apps that sells something: tap **Connect with Stripe**, finish onboarding, come back:
   the notice becomes "Stripe connected". Buy the cheapest item with a real card, check the order arrives (Stripe dashboard →
   Developers → Webhooks → the endpoint shows a 200), refund it from your own Stripe dashboard.

New Fly secret names: `STRIPE_CONNECT_ENABLED` (both apps), `STRIPE_CONNECT_WEBHOOK_SECRET` (vibe-proxy),
`STRIPE_SECRET_KEY` (vibe-proxy, already added on 16 Dec, same value as vibecoder-api's), optional `STRIPE_CONNECT_CLIENT_ID`
(vibecoder-api) and `STRIPE_CONNECT_FEE_BPS` (vibe-proxy). No existing secret was changed.

## Tests

- `platform`: `pay/test/connect.test.mjs` (fakes + local Postgres), the cross-tenant gate (admin `stripe-connection` routes, the
  webhook route while off), migrations.
- `backend`: `test/integration/stripeConnect.test.mjs` (fake Stripe client and proxy admin).
- Real Stripe **test mode**, end to end: `backend/scripts/stripe-connect-testmode.mjs` (usage at the top of the file; needs a test
  key, `stripe listen`, local Postgres). It creates a real Standard account and onboarding link, connects an API-filled test
  account that can take charges, creates a real Checkout Session on it, pays it with Stripe's test token `tok_visa`, and checks
  that the Stripe-signed `checkout.session.completed` arrives at the Connect webhook and records one order, and that deleting the
  test account makes Stripe send `account.application.deauthorized`, which removes it from every app. It deletes its test
  accounts at the end. Never run it with a live key (it refuses).
