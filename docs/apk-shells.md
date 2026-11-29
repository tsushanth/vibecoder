# APK shells: which one is the default, and how links behave

`POST /build-apk` on the worker builds an Android app from a generated bundle with one of two templates.

| | legacy (`worker/apk-template`) | capacitor (`worker/apk-template-capacitor`) |
|---|---|---|
| Chosen by | default; `shell: 'legacy'` | `shell: 'capacitor'` in the request body (needs `host`) |
| Who sends `shell` today | nobody: `backend/routes/projects.routes.js` (export-apk) sends `host` only, so every export from the app is legacy | only a direct worker call |
| Page origin | `https://<app>.vibebuild.cc` through `WebViewAssetLoader` (file:// only when no host is sent) | `https://<host>` through Capacitor's local server |
| Native features | none (plain WebView) | `vibe.device`: camera, geolocation, share, haptics (Capacitor 7.6.9, vendored) |
| Declared permissions | INTERNET | INTERNET, CAMERA (not required), coarse and fine location, VIBRATE; checked after every build and the build fails closed |
| minSdk / targetSdk | 24 / 34 | 24 / 35 |
| Size (APK as built) | about 2.4 MB release (worker log), 3.2 MB debug | 6.9 MB debug (release not measured) |
| WebView version handling | none: runs on whatever System WebView is installed | Capacitor checks the WebView major version (minimum 55) |
| Signing | key from the build host environment; falls back to a file next to the template when the variables are missing | same variables, no fallback: the build fails without them |
| Startup time | not measured | not measured |

## Link handling (both shells and the in-app preview)

A page inside an exported app must never strand the user on a browser error page. The rules live in one pure function, `UrlPolicy.decide`, and are the same in all three places:

- The app's own origin stays in the WebView. Everything else on the web (`https://wa.me/...`, other sites) goes to the system with `ACTION_VIEW` and the page is left exactly as it was, so an in-memory cart survives.
- `whatsapp:`, `tel:`, `mailto:`, `sms:`, `smsto:`, `upi:` and `geo:` go to the system. `whatsapp://send` falls back to `https://api.whatsapp.com/send` when no app handles it. When nothing can handle a link the user sees a short message and nothing crashes.
- `intent:` links are never started. Only the `scheme` parameter is read, the target is rebuilt as `<scheme>:<rest>` and checked against the list above, and `S.browser_fallback_url` is used only if it is http or https. Component, package, selector, action and extras are ignored.
- Any other scheme (`market:`, `content:`, `file:` outside the app, `ftp:`, unknown) is dropped. Iframes can load web pages but cannot start another app.
- `window.open` and `target=_blank` are routed the same way: external targets go to the system, the app's own pages load in place (so Back works). Popups without a user gesture are refused. Only http(s) pages and the app's own files are ever loaded into the app's WebView from a popup: `data:`, `blob:`, `about:` and `javascript:` targets are ignored, so a frame cannot replace the app page.
- An `intent:` link that points at the app's own origin loads the rebuilt URL (never the `intent:` URL itself).
- Navigations that start another app without a user gesture (a script, a redirect) go through a small token bucket (2 at once, then 1 per 3 seconds), so "tap Pay, wait for the server, then redirect" works but a script cannot loop `tel:`, `upi:`, `sms:` or external launches. Launches that follow a tap are not limited.

Known limits: a page cannot detect a failed hand-off (a WebView that has agreed to open a window cannot return `null` to the page afterwards), the user sees the message instead. Going Back from one in-app page to another re-runs the earlier page (WebView has no back/forward cache), so state that must survive page changes belongs in `localStorage` or `sessionStorage`. The message text in the exported shell is English only.

The decisions are in two pure Kotlin files (`UrlPolicy.kt` for what to do with a URL, `LinkCore.kt` for the gesture/rate-limit/no-handler/popup logic behind a small `LinkHost` interface) and are unit tested with fakes (`UrlPolicyTest`, `LinkCoreTest`, including the no-gesture popup refusal, the rate limit with a fake clock and a launch that throws `SecurityException`). `LinkRouting.kt` is the thin Android glue.

The policy exists twice on purpose, because the worker builds the template from its own folder: `worker/apk-template/app/src/main/java/com/vibebuild/export/{UrlPolicy,LinkCore,LinkRouting}.kt` and `android/app/src/main/java/com/kreativekoala/vibecoder/ui/preview/`. `worker/test/apk/linkPolicy.test.mjs` fails if the copies differ (apart from the package line). Both run the same `UrlPolicyTest`.

The worker host keeps a hand-maintained copy of the legacy template: after merging, the changed files under `worker/apk-template/app/src/main/java/com/vibebuild/export/` (`MainActivity.kt`, `UrlPolicy.kt`, `LinkCore.kt`, `LinkRouting.kt`) and `worker/apk-template/app/build.gradle.kts` have to be copied there for new builds to get the fix. Apps already exported keep the old behaviour until they are exported again.

## Release note: flows that change for exported apps

Everything except the app's own host now leaves the app. The system browser has no cookies, session or opener from the app, and the exported APK has no App Link or custom-scheme filter, so a return URL lands in the browser, not in the app.

- **Redirect-based checkout and sign-in** (`location.href = checkoutUrl`, `signInWithOAuth` redirects, GitHub or Discord sign-in): the user now finishes in the system browser and does not come back to the app's session. Before, these ran inside the app. Google sign-in already refuses embedded WebViews, so nothing changes there.
- **Popup-based sign-in and payment** (PayPal buttons, `signInWithPopup`, Facebook or Auth0 popups that rely on `window.opener` or `postMessage`): the popup opens in the system browser without an opener, so the page keeps waiting. Before, the popup replaced the page, which did not work either.
- **`window.open()` followed by `document.write` / `print`** (receipt or invoice windows): the window handed back to the page is a placeholder that is thrown away, so nothing is shown.
- **`data:` links longer than 16384 characters** are ignored (CSV or file export links built as data URLs). `data:` and `blob:` URLs used as image or media sources inside the page are not navigations and are unaffected.
- **POST forms to other sites** (`<form method="post" action="https://other">`) are not routed (WebView does not call the navigation hook for POST) and still load the other site inside the app. GET forms are routed.
- **Unchanged:** relative links, `#anchors`, the app's own pages, iframes, `fetch`/XHR, `target=_blank` to the app's own host (loads in place), and `mailto:`/`tel:` (new: they now open the mail app or dialer, with a message if there is none).
