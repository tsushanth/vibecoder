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
- `window.open` and `target=_blank` are routed the same way: external targets go to the system, the app's own pages load in place (so Back works). Popups without a user gesture are refused.

Known limits: a page cannot detect a failed hand-off (a WebView that has agreed to open a window cannot return `null` to the page afterwards), the user sees the message instead. Going Back from one in-app page to another re-runs the earlier page (WebView has no back/forward cache), so state that must survive page changes belongs in `localStorage` or `sessionStorage`. The message text in the exported shell is English only.

The policy exists twice on purpose, because the worker builds the template from its own folder: `worker/apk-template/app/src/main/java/com/vibebuild/export/{UrlPolicy,LinkRouting}.kt` and `android/app/src/main/java/com/kreativekoala/vibecoder/ui/preview/`. `worker/test/apk/linkPolicy.test.mjs` fails if the copies differ (apart from the package line). Both run the same `UrlPolicyTest`.

The worker host keeps a hand-maintained copy of the legacy template: after merging, the changed files under `worker/apk-template/app/src/main/java/com/vibebuild/export/` (`MainActivity.kt`, `UrlPolicy.kt`, `LinkRouting.kt`) and `worker/apk-template/app/build.gradle.kts` have to be copied there for new builds to get the fix. Apps already exported keep the old behaviour until they are exported again.
