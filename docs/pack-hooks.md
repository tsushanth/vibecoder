# Order hooks (hooks.js) and their static checks

Status: built, tested, **off by default** (`PACK_HOOKS_ENABLED` on the worker, must be exactly `true`). With it off, builds are byte-for-byte what they were.

## The problem this fixes

In the 2026-11-28 multilingual pilot, 5 of 5 generated WhatsApp shops sent the order to the wrong place: two wrote a made-up owner number into the code, three asked the customer for their own phone and opened `wa.me/<customer's number>`. None let the owner set a number. Prompting alone cannot fix this because the model invents what it is not given, so the platform now supplies the link builder and the owner number, and a static check rejects any page that builds its own link.

## What is wired (flag on)

| Piece | File | What it does |
|---|---|---|
| Runtime module | `worker/assets/hooks.js` | `hooks.order.send` builds the order text in the owner's language and opens `https://wa.me/<owner number>?text=...` on the customer's tap; with no valid owner number it opens nothing and shows a clear message plus a copy-text panel. `hooks.whatsapp.ownerLink`, `shareLink` (no number), `hooks.phone.normalize` (18 countries), `hooks.fmt` (money, number, date, plural, Turkish casing), `hooks.i18n`, `hooks.events` (beacon stub, no network). |
| Injection | `worker/lib/packhooks.js` | Like `injectSdk`: adds the real `hooks.js` next to an app that calls `hooks.*`, replaces a model-written one, never touches apps that do not use it. Also the rules block (`HOOKS_RULES`) appended to the generator rules. |
| Static checks | `worker/lib/packchecks.js` | Run from `staticChecks(files, { packs: true, packConfig })`, so they feed the existing fix pass. |
| Wiring | `worker/server.js`, `lib/checks.js`, `lib/browsercheck.js` | `PACK_ON` gates the rules, the checks, the browser check's file set and the injection. |

The owner number is read only from `window.PACK_CONFIG.owner.whatsapp` (a file the platform writes, `pack.config.js`, format `window.PACK_CONFIG = <JSON>;`). It is never read from localStorage, an input or the URL. Nothing writes `pack.config.js` yet: until the assembler and setup form exist, a generated shop has no number and shows the "not set" message instead of sending anywhere.

## Static checks

1. A `wa.me`, `api.whatsapp.com`, `web.whatsapp.com/send` or `whatsapp://` link outside `hooks.js`. If it carries a literal number that is not the configured owner number it gets its own message.
2. A run of 8 or more digits within 60 characters of a contact word (whatsapp, tel, phone, telefone, celular, nomor, numara, Arabic and Hindi words, and others) in app code.
3. An owner/shop/WhatsApp number key in `localStorage`.
4. A fake payment: simulation words (simulation, simulacao, simulasi, simulasyon, fake, demo payment, and others) within 200 characters of a payment word; a hand-built Pix, UPI or QRIS screen (rail word within 300 characters of a QR word).
5. Fallbacks: `hooks.*` used without `<script src="hooks.js">`; `ownerLink` or `shareLink` used with no `.ok` check anywhere; `hooks.whatsapp.linkTo` (any number) used in an app.
6. `pack.config.js` invalid, with an invalid owner number, written by the model (generation mode, `packConfig: null`) or different from the platform's config.

A model-written `hooks.js` is refused when the app uses the hooks API. The checks are scanners, not parsers: they judge what is written literally, and a determined page can build a link at run time in a way they cannot see. The runtime still only ever sends to the configured number.

## Not wired: `worker/assets/hooks-pay.js`

UPI link, Pix copy-and-paste payload, bank-transfer block, payment image block and allowlisted link-out, with tests in `worker/test/packs/pay.test.mjs`. Written before the scope was cut to WhatsApp orders. Nothing loads, injects or checks it. There is no QR encoder.

## Tests

`cd worker && node --test test/packs/` (no network, no model, no browser). Phone numbers in tests are synthetic.

## Device checks still needed (cannot be run from a build machine)

On a real Android phone: `wa.me` opening WhatsApp from Chrome, from the legacy APK shell (plain `WebViewClient`, no external-link handling: expected to open the wa.me web page), from the Capacitor shell, and from the in-app preview WebView; the copy button and the clipboard fallback; `window.open` behaviour in each shell; Mexico and Argentina mobile-prefix variants through the owner's "test it" step; the browser check (`fullChecks`) with the flag on, run with Chrome and puppeteer-core installed.
