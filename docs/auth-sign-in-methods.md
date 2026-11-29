# Per-app sign-in: what exists, what was added, what Google needs

## Today

Email link only (`vibe.auth.signIn(email)`): a one-time link, 15 minutes, 5 per address per hour, 20 per IP per hour, 200 per app per day, session JWT plus a server-side session row (30 days), English-only email.

## Evaluation of the next method

| Option | New external account | Works in an exported Android app | Cost and abuse | Verdict |
|---|---|---|---|---|
| Emailed one-time code | none (same mail sender) | yes: the person types the code, no link has to reopen the app | same mail cost as a link; guessing needs limits | **built** (below) |
| Magic link improvements (shorter wording, localisation) | none | no: a link opens the browser, not the app | none | worthwhile later, small |
| Google sign-in | Google Cloud project, OAuth consent screen, client ids | not with a plain WebView (Google refuses embedded browsers) | no mail cost; abuse is spam sign-ups | **specified**, not built: needs the owner (below) |
| Apple sign-in | Apple developer setup | n/a on Android | | not now |
| Phone / SMS code | an SMS provider | yes | a paid message per sign-in, fraud pumping | not now |

## Built: sign-in by emailed code (flag `AUTH_CODE_ENABLED`, off by default)

Proxy flag `AUTH_CODE_ENABLED=true`; worker flag `AUTH_CODE_ENABLED=true` (adds the SDK block and the rules; needs `VIBE_PROXY_ENABLED=true`). Off, `request` with `method: "code"` sends the usual link, a typed code is an ordinary `400 invalid_link`, and the SDK is the same bytes as before.

- `vibe.auth.requestCode(email)` posts `auth/request {email, method:'code'}`; `vibe.auth.verifyCode(email, code)` posts `auth/consume {email, code}` and signs in like a link (token stored, `onChange` fires). No new routes.
- Six digits from `crypto.randomInt`, valid 10 minutes, single use. A new request retires the address's earlier codes. Stored only as an HMAC-SHA-256 keyed with a key derived for codes alone (`vibe-enduser-code-v1`, not the session-token key) over app, address and code (a plain hash of six digits is guessable from a database copy). It lives in the existing `login_links` table, told apart by an `otp:` prefix on `email`, so there is **no migration**. A dedicated table with an attempts column is the cleaner follow-up.
- Request limits are the link limits, shared counters: 5 per address per hour (links and codes together), 20 per IP per hour, 200 per app per day (or the app's own override). Asking for a code cannot get around them.
- Guessing limits: only FAILED tries count (counted before the comparison, so parallel guesses cannot exceed a cap, and handed back when the code is right): 5 per issued code (then that code is dead), 10 per address per 6 hours across all its codes, 30 per IP per hour across addresses, so a whole office behind one address signs in freely. At most about 40 guesses a day against one address, against 10^6 possible codes. An IP over its limit gets `rate_limited` (429); an address or code over its limit gets `too_many_attempts` (429); the app should say "too many tries, wait and ask for a new code".
- Wrong, expired, used, never-issued and other-address codes all answer the same `invalid_code`. The request answer is the same whether or not the address has an account.
- Known trade-offs: someone who knows an address can burn that address's current code with five wrong tries (a denial of service on that one code), and five requests exhaust the address's shared hourly budget for links and codes (this was already true for links). The person asks again after the hour, and the link method shares the same budget. The `too_many_attempts` answer appears only for an address with a live code, so it shows recent code activity.
- English-only email text, like the link.

Tests: `cd platform && node --test --test-concurrency=1 --test-force-exit auth/test/code.test.mjs` (service rules against a real Postgres, then HTTP with the real SDK, flag on and off).

## Spec: Google sign-in (not built)

**Why it is not cheap.** Google OAuth clients list exact authorized JavaScript origins and redirect URIs; wildcards are not allowed. Apps live on `https://<app>.vibebuild.cc` or a custom domain, so Google Identity Services in the page (origin per app) would need a console edit per app. Use one platform-owned origin for the whole OAuth step instead.

**Flow (authorization code with PKCE through one platform origin, no per-app registration).**
1. App calls `vibe.auth.google()`. The SDK opens a popup (or, in a shell, a Custom Tab) to `https://<proxy host>/auth/google/start?app=<id>&return=<app origin>`; the proxy checks `return` against that app's own origin and domains, creates `state` and a PKCE verifier (server-side, single use, 10 minutes) and redirects to Google with scope `openid email`.
2. Google redirects to the one registered URI `https://<proxy host>/auth/google/callback`. The proxy checks `state`, exchanges the code (client secret stays server-side), verifies the ID token (signature against Google's JWKS with caching, `iss`, `aud` = our client id, `exp`, nonce) and requires `email_verified === true`.
3. The proxy mints a single-use exchange code (60 seconds, stored hashed), and returns the popup to the app's origin with `postMessage` (target origin = the checked return origin). The SDK posts it to `auth/exchange` and receives the session like any other sign-in. No session token ever appears in a URL.
4. The user is matched by verified email to the same `end_users` row as email sign-in, so one person has one account across methods. A stable Google `sub` should be stored with the user (needs a small table or column: a migration), or the email is the only key and a later email change creates a second account.

**What the owner must supply.** A Google Cloud project; OAuth consent screen set to External and moved to production (testing mode caps users and expires grants); a Web application OAuth client with the one redirect URI above; its client id and secret as proxy secrets (`GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, never in the repo); a verified domain, a public privacy policy and terms URL for the consent screen. Flag `AUTH_GOOGLE_ENABLED=true` when built.

**Android shells.** Google blocks OAuth in embedded WebViews (`disallowed_useragent`). The generated shells would need a Custom Tab round trip with a deep link back, or native Credential Manager sign-in, which needs an Android OAuth client per package name and signing key: not workable per generated app. Until that is solved Google sign-in is a web-only method; email code is the method that works in the shell.

**Abuse and safety.** Per-IP limits on start and callback; `state` and PKCE mandatory; exact redirect URI; return-origin allowlist from the app record; refuse unverified emails; refuse linking when the email domain is empty; log counts only, never tokens; account deletion removes the stored `sub`. Tests would stub Google's JWKS and token endpoint like the Stripe harness stubs Stripe.

**Effort.** About two agent days for the flow and tests once the owner has supplied the client; the Android part is separate and unsolved.
