# Growth measurement, client side (Android + website)

Added for the "who comes, and how far do they get, by language and country" question. The backend stores what the clients send; this
page is only about what the clients now send and how to read the website numbers.

## Request contract (Android and web, both optional)

| Field | Where | Value |
|---|---|---|
| `locale` | `POST /api/auth/register` (signup and every launch/session), `POST /api/projects/generate` (project create), `POST /api/projects/save` | BCP-47 device language tag, from `Locale.toLanguageTag()` on Android ("pt-BR", "zh-Hant-TW") and `navigator.language` on web. Omitted when unknown. |
| `uiLanguage` | same three requests | The language the app shows: Android `AppLanguage.current()` (follows the in-app language picker: "en", "pt", "zh-TW"), web the site language (`<html lang>`). Omitted when unknown. |

Compatibility: the backend reads named fields from the JSON body and has no strict body validation, so an older backend ignores both
fields. An older app simply does not send them (bodies are byte-identical, tested). The device locale on Android is read from the
system resources, not `Locale.getDefault()`, so the in-app picker does not hide the phone's own language.

No new permission, SDK or identifier. Play Data safety: a device language tag sent with the account request is not a new data type
beyond what the backend agent drafts for locale/country storage; no change was made here.

## Website (Gaugemint, vibebuild.cc)

- Every page view the tag counts carries props `lang` (language code only, "pt" for "pt-BR") and `ui_lang`, via the Gaugemint
  `script.pageview-props.js` variant and `event-lang` / `event-ui_lang` attributes on the tag (`web/src/lib/analytics.ts`,
  `web/src/components/analytics/GaugemintTag.tsx`). The path of each page view is the page address the tag already records.
- Events `signup`, `first_project`, `first_build` (props `lang`, `ui_lang`, `path`), each once per browser: `signup` from the email form
  and from the Google callback when that sign-in created the account (auth server timestamps), `first_project` when the build is
  queued, `first_build` when the build result arrives. "First" means first in this browser: a person who signs in on a second
  browser counts again, so use the backend views for exact first-event counts and these for the by-language shape of the web funnel.
- Not counted: Do Not Track, Global Privacy Control, localhost, automated browsers, and any browser with the opt-out flag.
  **Internal traffic:** open any page of the site once with `?vb_ignore=1` (sets localStorage `plausible_ignore=true`, the key the
  Gaugemint script already honours, so page views and events share the switch); `?vb_ignore=0` clears it. No cookie and no IP list.
- There is no consent banner on the site, so there is nothing further to honour.
- Never sent: account id, email, name, prompt, query string.

## Funnel by language / country / locale

`scripts/growth/funnel-by-dimension.mjs` prints the funnel from the backend views. View and column names are parameters (the backend
README names them); see the header of the script. Groups below `--min-n` (default 30) are flagged "not conclusive".

```
SUPABASE_URL=... SUPABASE_READ_KEY=... node scripts/growth/funnel-by-dimension.mjs \
  --by language --view <view> --group-col <column> --steps <entry,step2,step3>
node --test scripts/growth/
```
