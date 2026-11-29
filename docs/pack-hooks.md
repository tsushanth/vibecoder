# Order hooks (hooks.js) and their static checks

Status: built, tested, **off by default** (`PACK_HOOKS_ENABLED` on the worker, must be exactly `true`). With it off, builds are byte-for-byte what they were.

**The flag covers only the direct generation path** (`runDirect` in `server.js`: the OpenRouter chain, which needs `OPENROUTER_API_KEY` and `DIRECT_PERCENT` above 0). Builds that go through the Claude CLI path get no hooks, no rules block and no checks, so turning the flag on does nothing for them. To reach the pilot's builds either set `DIRECT_PERCENT=100` or wire the same three calls into the CLI path (a separate change).

## The problem this fixes

In the 2026-11-28 multilingual pilot, 5 of 5 generated WhatsApp shops sent the order to the wrong place: two wrote a made-up owner number into the code, three asked the customer for their own phone and opened `wa.me/<customer's number>`. None let the owner set a number. Prompting alone cannot fix this because the model invents what it is not given, so the platform now supplies the link builder and the owner number, and a static check rejects any page that builds its own link.

## What is wired (flag on)

| Piece | File | What it does |
|---|---|---|
| Runtime module | `worker/assets/hooks.js` | `hooks.order.send` builds the order text in the owner's language and opens `https://wa.me/<owner number>?text=...` on the customer's tap; with no valid owner number it opens nothing and shows a clear message plus a copy-text panel. `hooks.whatsapp.ownerLink`, `shareLink` (no number), `hooks.phone.normalize` (18 countries), `hooks.fmt` (money, number, date, plural, Turkish casing), `hooks.i18n`, `hooks.events` (beacon stub, no network). |
| Injection | `worker/lib/packhooks.js` | Like `injectSdk`: adds the real `hooks.js` next to an app that calls `hooks.*`, replaces a model-written one, never touches apps that do not use it. Also the rules block (`HOOKS_RULES`) appended to the generator rules. |
| Static checks | `worker/lib/packchecks.js` | Run from `staticChecks(files, { packs: true, packConfig })`, so they feed the existing fix pass. |
| Wiring | `worker/server.js`, `lib/checks.js`, `lib/browsercheck.js` | `PACK_ON` gates the rules, the checks, the browser check's file set and the injection. |

The owner number is read only from `window.PACK_CONFIG.owner.whatsapp` (a file the platform writes, `pack.config.js`, format `window.PACK_CONFIG = <JSON>;`), normalised once, with the country in the config (`owner.country`) or a leading `+`; a bare national number is refused as invalid, never read as international. There is no function that takes a number: `hooks.whatsapp.ownerLink(text, { lang, maxEncoded })` ignores every other option, and the whole `hooks` object is frozen. Nothing writes `pack.config.js` yet: until the assembler and setup form exist, a generated shop has no number and shows the "not set" message instead of sending anywhere.

`hooks.order.send` never loses an order silently: a missing or invalid owner number, an invalid order (float price, string quantity, empty name), a blocked window or an exception each show a message in the owner's language plus a copy-text panel (inserted after `opts.anchor` when given, scrolled into view and focused). An order over the 1,500-character encoded cap is sent shortened and the customer is told, with the full text to copy. The cap cannot be raised by a caller.

For an edit, the project's `pack.config.js` and `hooks.js` (any version, recognised by its first line) are taken out of what the model sees and is checked, the config is used for the owner-number comparison, and `hooks.js` is re-injected at the current version.

## Static checks

A link to a recipient is refused in any app; a link with no recipient (`wa.me/?text=...`, `api.whatsapp.com/send?text=...`) is a plain share and is fine, unless a `phone` parameter or token (`&phone=`, `'phone'`, `searchParams`) follows within about 300 characters in the same file. The other pattern checks run only on shop-like apps: order-like ones (use `hooks.*`, mention `PACK_CONFIG` or WhatsApp, or link to a recipient) get the phone-number, simulation-word and owner-storage checks; apps that only name Pix, UPI or QRIS get just the hand-built QR screen, payment-claim and card-input checks, so a loan simulator that lists Pix is left alone; a loan simulator, a hotline page or an Indonesian price list are left alone with the flag on. Text files scanned: html, js, jsx, mjs, cjs, ts, tsx, json, svg, vue.

1. A `wa.me`, `wa.link`, `api.whatsapp.com`, `whatsapp.com/send`, `whatsapp://` or WhatsApp-package intent link outside `hooks.js`, also when built from joined string literals. A literal number that is not the configured owner number gets its own message.
2. A hardcoded phone number that is not the configured owner number (the configured one may be shown as text): a `+` number, a `(11) 91234-5678` shape, a written-out number with groups (`555-123-4567`, `11 91234-5678`, `0812-3456-7890`), a digit string that is a valid number for a country the normaliser knows (a plain run must also look like a mobile number there and must not be a valid EAN-13), 10 to 11 digits right after a contact word, or a 10 to 11 digit run with separators or a leading 0 within 60 characters of one. Not flagged: dates (also with a time), thousands-separated prices (dots or spaces), decimals, CPF, ids like `ORD-123`, 10 digits starting with 1 (epoch seconds, prices), barcodes. Inline SVG blocks (their `<text>`, `<title>` and `<desc>` stay), drawing attributes inside tags (`d`, `points`, `viewBox`, `transform`) and path-data strings are ignored; plain JS variables named `d` or `path` are not. At most 300 country-code lookups per page.
3. The owner number kept in localStorage, sessionStorage or a cookie: literal or constant keys, aliases of the storage object, and a JSON blob with an owner field. `customerWhatsapp`-style keys are the customer's own and are fine.
4. A fake payment: simulation words near a payment word, "payment approved" style claims (not on a page that really uses `vibe.pay`), hand-built Pix, UPI or QRIS screens with a QR, card-number inputs.
5. The app reading, writing or replacing `window.PACK_CONFIG`, `window.hooks` (by any spelling, including `defineProperty` and `delete`), anything inside `hooks.*`, or touching the country table. At run time `hooks`, its namespaces and every table it uses (country table, language table) are deeply frozen.
6. Fallbacks: `hooks.*` used without `<script src="hooks.js">`; the result of `ownerLink` or `shareLink` not read through `.ok` (chained or via the variable it was stored in); `linkTo`, under any spelling.
7. `pack.config.js` invalid, with an invalid owner number, written by the model (generation mode, `packConfig: null`) or different from the platform's config.

A model-written `hooks.js` is refused when the app uses the hooks API. The checks are scanners, not parsers: they judge what is written literally, and a determined page can build a link at run time in a way they cannot see. The runtime still only ever sends to the configured number.

## Not wired: `worker/assets/hooks-pay.js`

UPI link, Pix copy-and-paste payload, bank-transfer block, payment image block and allowlisted link-out, with tests in `worker/test/packs/pay.test.mjs`. Written before the scope was cut to WhatsApp orders. Nothing loads, injects or checks it. There is no QR encoder.

## Tests

`cd worker && node --test test/packs/` (no network, no model, no browser). Phone numbers in tests are synthetic.

## Device checks still needed (cannot be run from a build machine)

On a real Android phone: `wa.me` opening WhatsApp from Chrome, from the legacy APK shell (plain `WebViewClient`, no external-link handling: expected to open the wa.me web page), from the Capacitor shell, and from the in-app preview WebView; the copy button and the clipboard fallback; `window.open` behaviour in each shell; Mexico and Argentina mobile-prefix variants through the owner's "test it" step; the browser check (`fullChecks`) with the flag on, run with Chrome and puppeteer-core installed.
