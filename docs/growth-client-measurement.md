# Growth measurement, client side (Android + website)

Added for the "who comes, and how far do they get, by language and country" question. The backend (PR #169) stores what the clients
send and emits the server-side events (`signup_completed`, first project, first build) once per account. The clients add only what
the server cannot see: the phone's language, and the language of website visitors.

## Request contract (Android and web, both optional)

| Field | Where | Value |
|---|---|---|
| `locale` | `POST /api/auth/register` (signup and every launch/session), `POST /api/projects/generate` (project create), `POST /api/projects/save` | Plain BCP-47 language tag, `language[-Script][-REGION]` ("pt-BR", "zh-Hant-TW", "es-419"). Android: the phone's language (see below). Web: `navigator.language`. Omitted when unknown. |
| `uiLanguage` | same three requests | The language the app shows: Android `AppLanguage.current()` (follows the in-app language picker: "en", "pt", "zh-TW"), web the site language (`<html lang>`). Omitted when unknown. |

**Tags are normalised before sending.** Android 14+ adds "-u-" keywords for regional preferences and numbering systems
(`en-US-u-fw-mon-mu-celsius`, `ar-EG-u-nu-latn`, `th-TH-u-nu-thai`), and some locales carry a variant (`ca-ES-valencia`,
`de-DE-1996`). The backend accepts only the plain shape, so the app sends `en-US`, `ar-EG`, `th-TH`, `ca-ES`, `de-DE`
(`Locale.Builder` with language, script and region only). The web does the same check and sends nothing for a tag of another shape.

**Where the phone's language comes from.** The in-app language picker changes `Locale.getDefault()` for the app, so the app never
reads that for `locale`. From Android 13 it asks `LocaleManager.getSystemLocales()` (documented to ignore per-app languages); before
that, `Resources.getSystem()`. If neither can be read, `locale` is left out (unknown), never filled with the app's own language.
A unit-test seam (`RequestLocale.systemLocales`) pins which source is used. Not verified on a device (no device tests were run).

Compatibility: the backend reads named fields from the JSON body and has no strict body validation, so an older backend ignores both
fields. An older app simply does not send them (bodies are byte-identical, tested). No new permission, SDK or identifier. Play Data
safety: a device language tag sent with the account request is not a new data type beyond what the backend PR drafts for locale and
country storage; nothing changed here.

## Website (Gaugemint, vibebuild.cc)

What the tag does now (`web/src/lib/analytics.ts`, `web/src/components/analytics/GaugemintTag.tsx`):

- Every counted page view carries props `lang` (browser language, language code only: "pt" for "pt-BR") and `ui_lang` (site language),
  through the `script.pageview-props.exclusions.js` variant of the Gaugemint tag and `event-lang` / `event-ui_lang` attributes. The
  path of each page view is the page address the tag already records.
- **Only the public pages are counted** (`data-include`: `/`, `/about`, `/faq`, `/blog`, `/blog/*`, `/browse`, `/terms`, `/privacy`,
  `/sms`, `/delete-account`, `/connect`). The tag survives single-page navigation, so before this change it kept reporting
  signed-in routes (`/project/<id>`, `/callback`, `?redirect=`) after a visitor moved from a public page into the app. Pages outside the
  list now send nothing. `/login` and `/signup` are outside the list, so the "reached /signup" step of the web funnel is no longer
  visible in Gaugemint; signups themselves come from the backend. Add `/signup` to `COUNTED_PATHS` to get that step back.
- Not counted: Do Not Track (navigator and window), Global Privacy Control, localhost, automated browsers (`webdriver`, Cypress,
  PhantomJS, Nightmare) and any browser with the opt-out flag.
- **Internal traffic:** open any page of the site once with `?vb_ignore=1`. That writes localStorage `plausible_ignore=true`, the key
  the Gaugemint script already honours (the tag then does not load at all), and removes the parameter from the address bar.
  `?vb_ignore=0` clears it. No cookie, no IP list. **ePrivacy note:** this flag is a localStorage write, made only in a browser that
  opened the link on purpose; the site otherwise writes nothing for analytics (no cookie, no marker, no id).
- There is no consent banner on the site, so there is nothing further to honour.
- Every page now sends `Referrer-Policy: strict-origin`, so a page load from a signed-in page (`/project/<id>`) reaches the counter
  with the origin only as "the page you came from", never the path.

What reaches Gaugemint, honestly: the tag sends the full page address (including any query string and fragment) and the referrer to
Gaugemint over HTTPS. What Gaugemint then stores is decided in its own repository and is NOT verified from this one: it is reported
to drop the query string and fragment and to keep the `utm_*` values as their own fields, so treat the page address as sent in full
and the stored form as unverified here. Nothing in the address of a public page is an account id; `/connect` can carry a Telegram
link code in its query string, and that is sent with the page address in the same way. The visitor code is derived on the server from the
request address and browser, as for any page view; no id from this site is sent.

`lang` and `ui_lang` are read once when the tag loads. A language switch on the site reloads the page (the site language is a cookie
read on the server), which loads the tag again. The tag has no subresource-integrity hash (it is a living script on our own analytics
host) and the site sends no Content-Security-Policy; both unchanged from before. The host is spelled `guagemint.com` on purpose: both
`guagemint.com` and `gaugemint.com` serve the same app and the first is kept for embedded scripts (Gaugemint notes, 2026-11-25).

Gaugemint's read API may not break down by an event prop yet; the props are stored with the events.

## Funnel by language / country / locale

`scripts/growth/funnel-by-dimension.mjs` prints the funnel from the backend view `vb_growth_funnel_by_segment`, which has **one row
per (dimension, segment)**; `--dimension` (country, locale, locale_lang, locale_region, prompt_lang, prompt_script, platform) picks
one, because every person is counted once in each dimension and rows of different dimensions must never be added. Segments below
`--min-n` (default 30) are flagged "not conclusive".

The views are not readable by the `anon` or `authenticated` roles, so reading them needs the database owner. The script takes **no key,
password or URL as an argument and prints none**. Either:

```
# 1. someone who owns the database exports the rows (Supabase SQL editor: select json_agg(t) from vb_growth_funnel_by_segment t),
#    then anyone can run:
node scripts/growth/funnel-by-dimension.mjs --dimension locale_lang --input funnel.json

# 2. the database owner, from their own shell with PGHOST/PGUSER/PGPASSWORD/PGDATABASE already set (never typed into a command):
node scripts/growth/funnel-by-dimension.mjs --dimension country --psql
```

Tests: `node --test scripts/growth/` (a fixture shaped like the real view, including the case where "en" appears in two dimensions).

## Deploy plan

1. Merge and deploy the backend PR (#169) with its migration first. Until then the new fields are ignored.
2. Web: `flyctl deploy --remote-only` from `web/` of a clean `main` worktree (Fly app `vibebuild-web`); no new env or secrets.
3. Android: bump `versionCode` (81 now) and release through Play; old backends ignore the new fields.
4. After deploy: 200 on `/`, `/about`, `/faq`, `/connect`, `/signup`; the Gaugemint tag only on the public pages, with
   `data-domain`, `data-include`, `event-lang`, `event-ui_lang`; Gaugemint requests return 2xx; Do Not Track, Global Privacy Control
   and `?vb_ignore=1` send nothing; the share of recent Android 14+ signups with a NULL locale is low once backend and app are out.
