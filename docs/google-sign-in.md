# Google sign-in for end users of generated apps

"Continue with Google" on the sign-in screen of apps built with VibeBuild. Built behind two flags; both are off until the owner
creates the Google OAuth client below.

## How it works

- One shared Google OAuth client for every app, with ONE redirect URI: `https://vibe-proxy.vibebuild.cc/auth/google/callback`.
- The app's button calls `vibe.auth.signInWithGoogle()`. The browser goes to
  `https://vibe-proxy.vibebuild.cc/<appId>/auth/google/start?return=<current page>`. The proxy checks that the app exists and is
  enabled, that `return` is https on the app's own origin (`<appId>.vibebuild.cc` or one of its custom domains), rate-limits per IP
  (30 an hour), and sends the person to Google (scope `openid email`, `prompt=select_account`, PKCE S256).
- The `state` holds the app, the return page, the OIDC nonce and the PKCE verifier, sealed with AES-256-GCM under a key derived from
  `VIBE_MASTER_KEY`. It cannot be read or changed and expires after 10 minutes.
- On the way back the proxy exchanges the code at Google's token endpoint and checks the id_token claims (issuer, audience = our
  client id, expiry, nonce, `email_verified`). It then stores a one-time login link for (app, email), valid for 2 minutes, and sends the
  person back to the return page with `?vibe_login=<token>`. The SDK's existing magic-link code trades that for a session, so a Google
  sign-in and an emailed sign-in for the same address are the same account in that app.
- Errors go back to the app as `?vibe_login_error=<code>` (`cancelled`, `expired`, `email_not_verified`, `rate_limited`,
  `app_disabled`, `google_failed`, `unavailable`); the SDK reads it into `vibe.auth.googleError` and removes it from the address bar.
- Code: `platform/auth/google.js`, wired in `platform/proxy-app/{config,server,start}.js`. SDK block `vibe.auth.google` in
  `platform/sdk/vibe.js` (= `worker/assets/vibe.js`), cut out by `worker/lib/sdkflags.js` unless the worker flag is on or the app
  already calls it.

## What Google's screen shows (read this before promising per-app branding)

Google's account chooser and consent screen show the OAuth client's **app name, logo and domain**, set once on the consent screen.
With one shared client that is one name for the whole platform: it says "VibeBuild" (or whatever name is chosen below) on
`vibebuild.cc`. It cannot show each app's own name. It does not show a UUID or an app's subdomain either, because the redirect URI
is on `vibe-proxy.vibebuild.cc` and the verified domain is `vibebuild.cc`.

The app's own name goes on the app's own sign-in screen: the generator is told to title it "Sign in to <App name>" with the Google
button first and the emailed code below it.

Per-app names on Google's screen would need one OAuth client (and one verified consent screen) per app. That is not built and is not
worth it for now.

## Where it does not work

Google refuses OAuth inside embedded browsers (error `disallowed_useragent`). `vibe.auth.googleAvailable` is false, and the generated
app shows only the emailed code, when the page runs:
- inside an exported Android app (Capacitor WebView) or any Android WebView (user agent contains `; wv)`);
- inside the Facebook, Instagram or LINE in-app browsers;
- inside an iframe (for example a preview pane), or over plain http.

So on Android it works in Chrome and in an installed PWA, not in the exported APK. Making it work in the APK needs a Custom Tab plus a
deep link back into the app; that is a separate piece of work.

## Owner steps (Google Cloud Console)

1. Go to https://console.cloud.google.com/ and pick a project for VibeBuild (reuse an existing VibeBuild project or create one named
   "VibeBuild").
2. **APIs & Services > OAuth consent screen** (newer console: **Google Auth Platform > Branding / Audience / Data access**):
   - User type / Audience: **External**.
   - App name: **VibeBuild** (this is what every end user sees on Google's screen).
   - User support email: a VibeBuild support address you read.
   - App logo: the VibeBuild logo (120x120 PNG). A logo makes Google check the brand before it is shown; follow what the console's
     verification page asks for (Google's rules here change, so trust the console over this note).
   - App domain: home page `https://vibebuild.cc`, privacy policy and terms URLs on vibebuild.cc.
   - Authorized domains: **vibebuild.cc**.
   - Developer contact email: yours.
   - Scopes (Data access): `openid` and `.../auth/userinfo.email` only. These are non-sensitive scopes.
   - Publishing status: press **Publish app** (move from Testing to In production). While in Testing, only listed test users can sign
     in and the grant expires after 7 days. openid and email need no security review; brand verification (name, logo, domain) may be
     asked for, and needs vibebuild.cc verified in Google Search Console under the same Google account.
3. **APIs & Services > Credentials > Create credentials > OAuth client ID**:
   - Application type: **Web application**. Name: "vibe-proxy".
   - Authorized JavaScript origins: leave empty (not used).
   - Authorized redirect URIs: add exactly `https://vibe-proxy.vibebuild.cc/auth/google/callback`.
   - Create, then copy the **Client ID** (`<number>-<id>.apps.googleusercontent.com`) and **Client secret** (`GOCSPX-...`).
4. Turn on the proxy side first (these are three NEW secrets on vibe-proxy; nothing existing is overwritten). This restarts vibe-proxy:
   ```bash
   flyctl secrets set GOOGLE_OAUTH_CLIENT_ID=... GOOGLE_OAUTH_CLIENT_SECRET=... GOOGLE_AUTH_ENABLED=true -a vibe-proxy
   ```
   The proxy refuses to start if `GOOGLE_AUTH_ENABLED=true` is set without a well-formed client id and a secret, so set all three in
   one command. Google sign-in also needs email sign-in to be on (RESEND_API_KEY set on vibe-proxy, which it is today).
   Check: `curl -sI "https://vibe-proxy.vibebuild.cc/<a real app id>/auth/google/start?return=https://<app id>.vibebuild.cc/"` answers
   302 to accounts.google.com.
5. Then the build box: set `AUTH_GOOGLE_ENABLED=true` in the worker's environment and restart it, so new builds get the SDK block and
   the generator rules (`withAuthGoogleRules` / `injectSdk({ authGoogle })`, wired in the build box's server.js). Do this only after
   step 4: an app built with the button while the proxy flag is off sends people to a 404 page.

To turn it off again: `flyctl secrets set GOOGLE_AUTH_ENABLED=false -a vibe-proxy` (an existing secret, changed on purpose) and
unset the worker flag. Apps already built with the button keep it; with the proxy flag off it leads to a 404.
