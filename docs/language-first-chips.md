# Language-first starter chips and chip-versus-typed tagging

Status: built, tested, **off by default**. Two flags, both must be exactly the string `true`:

| Flag | Where | What it turns on |
|---|---|---|
| `NEXT_PUBLIC_LANGUAGE_FIRST` | web, **build time** (`flyctl deploy --build-arg NEXT_PUBLIC_LANGUAGE_FIRST=true` from `web/`; put it in `fly.toml` `[build.args]` when enabling, so a later deploy without the flag does not silently turn it off) | the per-language chip rows on the Create page and the landing page, the landing-page control group, the chip reports, the `promptSource` / `chipId` / `landingArm` fields on the build request, `dir="auto"` on the prompt boxes |
| `LANGUAGE_FIRST_ENABLED` | backend, runtime env | the `prompt_source`, `chip_id`, `lf_lang`, `lf_arm` tags on a new build, the `prompt_source` and `prompt_lang` events, and the `POST /api/events/chip` route (404 while off) |

With both off, nothing is added to any request, event or page (tests: `web/src/lib/composerRender.off.test.mts` compares the real components' markup with the markup from before this change; `backend/test/integration/language-first.test.mjs` checks the routes). The backend flag also tags builds from clients that never send anything new (Android, Telegram, SMS): their language is worked out from the prompt text, and a prompt that is exactly a known suggestion is labelled a chip. Enable the backend first: with the web flag on and the backend flag off, the extra request fields are ignored and the report calls get a 404 that the page swallows.

## What this is for

A cheap demand test, not a feature. A visitor whose browser or site language has a set sees 3 to 4 plain app ideas in that language: an order list, a price list, a booking diary, a class schedule, and for Hindi a credit ledger and daily worker attendance.

**Every chip is an owner-only tool that works on one device.** The generator builds apps whose data stays in the visitor's own browser, so a booking page that customers fill in, or a price list that customers see change, would publish an app that cannot do what it says. The chips therefore ask for a booking diary the owner keeps, a price list the owner fills in and copies or prints, and so on, and the booking and price chips say the data stays on this device. The credit ledger and attendance chips ask for a copy or print button, because clearing the browser's data would otherwise delete a shop's records. Replace them with shared-data ideas only once the platform really stores data for several people. Tests keep this true: no chip may name a payment, a payment rail, a wallet or a card (the list covers the plain words and the local names in each language), none may say a customer picks, books or sees something, and the booking and price chips must say the data stays on this device.

The signal is passive: a tap, then a build, a publish, a return. Nothing asks the person for a reply.

## The chips

Sets: English, Spanish (es-419), Portuguese (pt-BR), Indonesian, Hinglish (Hindi in Latin letters), Hindi (Devanagari), Arabic (right to left), Turkish, Vietnamese. Source of truth: `web/src/lib/localeChips.ts`. Ids are `<set>_<idea>`, for example `ptbr_orders`; `suggested` is any chip from the generic idea list and `template` a starter template card. The backend refuses any id it does not know (`backend/lib/promptTags.js`), and a test fails if the two lists drift. The idea names are the same across languages where possible (`orders`, `prices`, `booking`, `schedule`) so tap shares can be compared.

Which sets a visitor sees (`chipSetsFor`):

0. `hi-Latn` first in the browser list, on an English or Hindi site: the Hinglish set.
1. Site language Spanish, Portuguese or Hindi: that set.
2. Any other non-English site language (French, German, Japanese, Chinese, Korean, Italian): none. Nobody sees English ideas under a French page.
3. English site language: the **first** browser language decides, because the site falls back to English for Arabic, Turkish, Vietnamese and Indonesian browsers. English set to India (`en-IN`) gets **both** the Hinglish set and the English set (the Hinglish guess is not evidence, and an English-first reader there still sees chips they can use).
4. A browser language with no set (Russian, Persian, ...): none.

### The landing page has a control group

Chips on the landing page replace the usual four chips, so half of the visitors keep the usual chips. The split is deterministic: a random id is created once in the visitor's own browser (`vb_lf_id`, never sent anywhere) and an even hash of it decides `chips` or `control`, so a visitor stays in the same arm on every visit. Blocked storage means control (an id that cannot be kept would change every visit). The arm travels with the pending prompt through sign-up and is sent with the first build as `landingArm`, stored as `lf_arm` on `build_started`. This is the one randomised comparison in the design, and it measures **landing placement only**: the language chips on the landing page versus the usual chips on the landing page, for visitors of the same language. It is not a test of chips against no chips. The Create page row is **additive** (it sits above the generic ideas for everyone) and is not randomised, so a `control` visitor who signs up sees the same language row on the Create page one step later and can tap it. Report `chip_id` presence in the control arm next to the `chips` arm, and read the difference as "language chips on the landing page versus on the Create page only".

Until the browser language is known the landing page renders a spacer instead of the usual chips, so a visitor never sees English chips and then a swap. Known limit: the layout still shifts. The spacer is 40 px; when the chips appear, one set of four chips wraps to two rows at 360 px wide, so the content below moves down by about 44 px (measured: the Play badge at 657 px in the server render and 701 px after hydration), and by about 136 px for `en-IN`, which gets two sets. Control-arm visitors and visitors without a set also get their usual chips only after hydration, not in the server HTML. Not fixed here (it would be a change to the page); check it before reading engagement numbers. Each row has its own `lang` and `dir` and its own group label (the set's heading, in its language), so a screen reader reads Arabic chips with an Arabic label. Chip buttons on the Create page have no tooltip (the whole prompt as a description is noise). The landing prompt box grows to show a long chip prompt.

Right to left: the Arabic row and its buttons carry `lang="ar" dir="rtl"`, so they read and wrap right to left on a left-to-right page, and the prompt boxes use `dir="auto"` so a filled-in Arabic prompt aligns right. The strings contain no direction marks (a test checks).

### Strings that need native review

Every label, heading and prompt in `localeChips.ts` is a machine-assisted draft and has **not** been read by a native speaker, including the ones reworded after review. Do not call any of it native quality. Ask a native reader to check, per set: heading, 4 labels, 4 prompts (natural wording, the register of a small shop owner, no literal-translation feel, correct script and punctuation, and for Arabic the right-to-left rendering on a phone). Counts: **9 headings, 36 labels, 36 prompts**.

Known wording risks to look at first, per language: **tr** the booking prompt and "yap" imperatives; **id** "reservasi" for the booking diary and "HP" against "ponsel"; **hi / Hinglish** the shopkeeper's register ("आसान", "सर्च", "मार्क करना", "उधारी खाता", "saara text", "Mazdooron ki hazri") and whether a Hinglish (Roman) app interface is wanted; **ar** neutral words for phone (الهاتف) and customer (العميل), modern standard not dialect, and the right-to-left rendering of an actually generated app; **es-419** one set for all of Latin America and Spain ("celular", "aula"); **vi** "nội dung" for on-screen text; **pt-BR, en** a quick pass. pt-PT browsers get pt-BR.

## What is recorded

| Event | When | Props (closed lists only) |
|---|---|---|
| `chip_set_shown` | a chip set was shown, once per page view: Create page (signed in, `POST /api/events/chip` with `{ shown }`); landing page as the Gaugemint event `Chip Set Shown` with `chip_set`, `lang`, `arm` (also sent for the control arm: the set it would have seen) | `chip_set`, `lang`, `source` |
| `chip_tapped` | a signed-in person taps a chip on the Create page, **once per chip per page view** (`POST /api/events/chip` with `{ chipId }`); landing page: Gaugemint `Chip Tap` with `chip_id`, `lang`, same rule | `chip_id`, `lang` (the chip set's language code), `source` |
| `build_started` | a new build starts | the usual props plus `prompt_source`, `chip_id`, `lf_lang`, and `lf_arm` when the build began on the landing page |
| `prompt_source` | same moment, once per new build when the source is known | `prompt_source`, `chip_id`, `source` |
| `prompt_lang` | same moment, once per new build | `lf_lang`, `source` |

`build_started` carries the tags so a funnel needs no join; the two standalone events exist so each can be counted on its own and are redundant otherwise (three writes per build). Delete them if write volume or a partial write matters.

`prompt_source`: `chip` (the text is exactly the chip), `edited-chip` (a chip was tapped and the text changed but at least half of the chip's distinct words remain), `typed` (no chip, or the chip text was replaced). The web app works this out and sends it; the server believes it only for those three words and a known chip id. A client can still claim `chip` for typed text; it is self-report by a signed-in person, so cross-check `chip_id`'s set against `prompt_lang` in the analysis (an untouched chip is detected as its own set's language, a test covers all 36). **A client that says nothing** (old Android, bots) gets `chip` only when its prompt is exactly a known suggestion (built-in, database, or a translated copy); otherwise the field is left **unset, not `typed`**, so an unrecognised chip tap is never counted as typing.

### `prompt_lang`, and how good it is

The label is stored under the key `lf_lang`, not `prompt_lang`: `prompt_lang` on `build_*` events and `projects.prompt_lang` is the growth detector (`backend/lib/promptLanguage.js`, docs/growth/README.md), which uses a different vocabulary (`und` where this one says `other`). The two were merged on 2026-12-18 and not unified; pick one before reading both side by side.

Script and stopword rules, no dependency and no model call (`backend/lib/promptLang.js`). Labels: `en es pt fr it de nl pl tr id ms vi hi hi-Latn ar fa ur he ru uk ko ja zh th bn ta te el`, plus four that mean "not told": `other` (Latin script and no confident language), `ar-script` (Arabic script with a Persian/Urdu-style letter and no Urdu or Persian word), `other-script` (a script with no label here, for example Gujarati), `und` (no letters). Rules that matter: Urdu is recognised by its own letters and words *before* Persian, because pe, che and gaf are ordinary Urdu letters (earlier versions read Urdu as Persian); Persian needs its own words; English wins no tie (English words are loaned everywhere, so `Order list app banao` is Hinglish) and a tie between two non-English languages is `other`; Indonesian and Malay share most words and are told apart only by the words only one of them uses (Indonesian when neither): Marathi and Nepali (Devanagari) are labelled `hi`, Serbian and Bulgarian (Cyrillic) `ru`. Only the first 2,000 characters are read.

**Measured, on a small hand-written set** (`backend/test/fixtures/promptLangSet.mjs`, report: `node backend/test/helpers/promptLangReport.mjs`): 30 short app-request lines per language for en, es, pt, id, hi-Latn, hi, ar, tr, vi, ur, fa and 8 for 16 other languages, 458 in all. They were written by hand alongside the rules, are not real user prompts and were not drawn at random, so **these figures are optimistic and are not an estimate for real prompts**. Correct / not told / confidently wrong:

| Language | Correct | Not told | Read as another language |
|---|---|---|---|
| en | 28 of 30 | 2 (`other`) | 0 |
| es | 22 of 30 | 8 (`other`) | 0 |
| pt | 24 of 30 | 6 (`other`) | 0 |
| id | 22 of 30 | 8 (`other`) | 0 |
| hi-Latn | 30 of 30 | 0 | 0 |
| hi | 30 of 30 | 0 | 0 |
| ar | 30 of 30 | 0 | 0 |
| tr | 26 of 30 | 4 (`other`) | 0 |
| vi | 30 of 30 | 0 | 0 |
| ur | 30 of 30 | 0 | 0 |
| fa | 18 of 30 | 10 (`ar-script`) | 2 (read as `ar`) |
| 16 others (8 each) | 121 of 128 (every language at least 6 of 8) | 7 (`other`) | 0 |
| **all** | **411 of 458 (90%)** | **45 (10%)** | **2 (0.4%)** |

The not-told lines are short and have no stopword ("una calculadora simple", "daftar belanja", "kronometre", "fiyat listesi"); a tie between Spanish and Italian on "una" also lands there. Persian is the weakest: many Persian prompts have no word on the Persian list. Hinglish and Hindi look perfect here because the Hinglish word list was built from the kind of lines in the set; expect lower on real Hinglish, which has no standard spelling. The share of `other` will be large for short prompts in any Latin-script language: read language shares among prompts that were told, and report the `other` share beside them.

Never stored: the prompt, the chip text, the label, an email. The recorder drops any value that is not on a closed list (`backend/lib/appEvents.js`, `backend/lib/promptTags.js`).

## Reading the funnel

Unit: the creator's **first build ever** (`build_kind = 'new'`), and only when that first build was made with the flag on and from the web or Android app (Telegram, SMS and API callers are excluded: they get a `prompt_lang` tag but never a chip). Everything below counts creators, not projects.

**Success is not "published".** A chip can produce a published app that does not do what the chip says (a booking page whose bookings never reach the owner, a price list that does not copy). Counting `publish` as a win would reward that. The success measure for a chip-started build is **published AND the app does what the chip says**. Events cannot tell the second half. Until build-quality checks (the generator's static checks and the planned gap detectors) store a per-project result, read it by hand: open a sample of the published chip-started apps (tens, not hundreds) and mark whether the thing the chip asked for works on one device; report that count next to the publish count. When a per-project check result exists, join it on the project and replace the hand read. Until then treat `published_7d` below as an upper bound.

```sql
-- the person's first new build EVER, from any source; keep it only if it carries the language-first tags
with first_ever as (
  select distinct on (user_id) user_id, created_at as t0, props
  from app_events
  where event = 'build_started' and props->>'build_kind' = 'new' and user_id is not null
  order by user_id, created_at
),
first_build as (
  select f.user_id, f.t0,
         f.props->>'prompt_source' as src, f.props->>'chip_id' as chip, f.props->>'lf_lang' as lang,
         f.props->>'lf_arm' as arm, f.props->>'source' as platform
  from first_ever f
  join users u on u.user_id = f.user_id and u.created_at >= :flag_on_at   -- events start 2026-11-10: an older account's first SEEN build is not its first
  where f.props ? 'lf_lang'                                            -- the first build ever was made with the flag on
    and f.props->>'source' in ('web', 'android')                           -- not Telegram, SMS or API
)
select coalesce(src, 'unknown') as src,                                    -- chip | edited-chip | typed | unknown (client did not say)
       coalesce(arm, 'not_landing') as arm,                                -- chips | control | not_landing
       platform, lang,
       count(*) as first_builds,
       count(*) filter (where exists (select 1 from app_events e where e.user_id = f.user_id and e.event = 'build_ready'
                          and e.created_at between f.t0 and f.t0 + interval '1 hour'))                                       as ready,
       count(*) filter (where exists (select 1 from app_events e where e.user_id = f.user_id and e.event = 'publish'
                          and e.created_at >= f.t0 and e.created_at < f.t0 + interval '7 days'))                            as published_7d,
       count(*) filter (where exists (select 1 from app_events e where e.user_id = f.user_id
                          and e.event in ('app_open', 'build_started', 'tweak_started', 'publish')
                          and e.created_at >= f.t0 + interval '1 day' and e.created_at < f.t0 + interval '8 days'))         as returned_7d
from first_build f
where f.t0 < now() - interval '8 days'                                    -- the return window must be fully observed
group by 1, 2, 3, 4 order by first_builds desc;
```

`ready` is joined on person and time only, not on `build_kind`: `build_ready` loses its `build_kind` when the in-memory start is gone (restart, cron sweep). Build-ready and publish carry no project id, so a person who builds twice within the hour can be matched to the wrong build; first builds only keeps that small.

Taps per set: distinct people who saw a set and tapped one of its chips, over distinct people who saw it: `chip_set_shown` and `chip_tapped` by `chip_set` (the set is the part of `chip_id` before the underscore) per `user_id`. Landing page: Gaugemint `Chip Set Shown` (denominator, per arm) and `Chip Tap`. A tap that never leads to a build shows as taps minus first builds started with that chip id.

Comparisons, in order of how much to trust them:

1. **Landing page, `chips` versus `control`, same language** (`arm` column): randomised, the only comparison that can say anything about an effect, and the effect is landing placement (the control arm still gets the chips on the Create page). It still needs the sample sizes below, halved by the split.
2. **Chip versus typed** (`src` column): self-selected. People who tap a chip may differ from people who type. An association, never an effect. Do not read it as causal and do not randomise it.
3. **Tap share by chip and set**: descriptive demand, not a preference between ideas that were never shown in turn.

Other caveats: `unknown` is every client that did not report a source and typed something that is not a known suggestion, so do not fold it into typed. A chip tapped and then replaced by unrelated text is `typed`, with the tap in `chip_tapped` only. A launch or traffic change moves every row at once: compare over the same weeks.

### How much data it takes

Let N be new creators a month and s the share of first builds that start from a chip (what this measures). The chip arm collects N x s creators a month; the typed arm is the rest.

Precision of the share itself: **Wilson 95% intervals**, in percent, for n first builds (these are not symmetric, and the lower bound is not below zero; the plain normal approximation understates the width exactly where the data will be):

| n first builds | share 5% | 10% | 20% | 40% |
|---|---|---|---|---|
| 20 | 0.9 to 23.6 | 2.8 to 30.1 | 8.1 to 41.6 | 21.9 to 61.3 |
| 50 | 1.1 to 13.5 | 4.3 to 21.4 | 11.2 to 33.0 | 27.6 to 53.8 |
| 100 | 2.2 to 11.2 | 5.5 to 17.4 | 13.3 to 28.9 | 30.9 to 49.8 |
| 200 | 2.7 to 9.0 | 6.6 to 14.9 | 15.0 to 26.1 | 33.5 to 46.9 |

If no first build in n comes from a chip, the one-sided 95% upper bound for the true share is 1 - 0.05^(1/n): 14% at n = 20, 5.8% at n = 50, 3.0% at n = 100, 1.5% at n = 200 (the "rule of three", 3 / n, is a rough shortcut that is too high at small n: 15.0% at n = 20 against 13.9% exact, 6.0% at n = 50 against 5.8%; it is within a tenth of a point only from n = 100).

Creators needed **per arm** to tell two rates apart (equal arms, 5% two-sided, 80% power). The plain normal-approximation figure is optimistic at these sizes; the continuity-corrected figure is closer to what a Fisher exact test needs, so plan on the second column:

| Rates compared | Normal approximation | With continuity correction (plan on this) |
|---|---|---|
| 20% vs 60% | 24 | 29 |
| 20% vs 50% | 40 | 47 |
| 20% vs 40% | 83 | 93 |
| 30% vs 50% | 95 | 104 |
| 15% vs 30% | 122 | 135 |
| 20% vs 35% | 140 | 153 |

With a small chip arm the chip side needs roughly 0.6 of those numbers (the other arm is much larger). For the landing-page randomised comparison both arms are half of the landing visitors, so the arms are equal but each is only a part of N.

Months until the chip arm reaches 25 or 60 creators:

| N new creators a month | s = 5% | s = 10% | s = 20% |
|---|---|---|---|
| 25 | 20 / 48 | 10 / 24 | 5 / 12 |
| 50 | 10 / 24 | 5 / 12 | 2.5 / 6 |
| 100 | 5 / 12 | 2.5 / 6 | 1.2 / 3 |
| 200 | 2.5 / 6 | 1.2 / 3 | 0.6 / 1.5 |

What follows: at a few dozen new creators a month, **the share (how many first builds start from a chip) and a count of chip-started builds that reach a working published app and return are readable in weeks to a few months; a chip-versus-typed or chips-versus-control difference in publish or return rate is only readable if it is very large (for example 20% against 60%, which needs about 29 creators in each arm, so months at the volumes above), and per language only the biggest languages have enough first builds at all.** Report counts and intervals, not winners, and decide on counts that are agreed in advance (for example "at least k distinct creators publish a chip-started app that works, in one language").

## Not built here (specs)

### Android

The Create screen's chips live in Kotlin (`CreateViewModel`, `SuggestionChips`, `TemplateRow`) and the server (`/api/projects/suggestions?lang=`), so adding them is not a resource-only edit and is left as a spec:

1. Send `promptSource` (`chip`, `edited-chip`, `typed`) and `chipId` (`suggested`, `template`, or a set id) in the `/generate` body, with the same rules as `lib/promptSource.ts`: remember the tapped chip's exact text, compare at Build.
2. Either port the nine sets as string resources (one `chip_<set>_<idea>_label` and `_prompt` pair per chip, plus a heading, selected by the same first-language rule) or serve them from the backend: when `LANGUAGE_FIRST_ENABLED` is on, `GET /api/projects/suggestions?lang=<code>` prepends the set for that language with `chipId` on each item. The server option needs one catalog copy on the backend and no app update to change wording.
3. POST `/api/events/chip` with `{ chipId }` on a tap (once per chip per screen visit) and with `{ shown: <set key> }` when a set is shown.
4. Until then the server labels an Android build a chip when its prompt is exactly a known suggestion, and leaves the source unset otherwise.

### In-language page behind the "Built with VibeBuild" bar

The bar on a published app (`deploy-server/promoBar.js`) links to the home page with `utm_source=builtwith`. The home page already follows the viewer's language for the 12 site languages, and with the flag on its starter chips follow the first browser language too, so a viewer arriving from a shared app already lands on in-language starting ideas. A dedicated remix page was not built because it needs more than a link change:

1. A public route, for example `/make/<subdomain>`, that shows the published app in a frame and a "make your own like this" button; the app's owner must have chosen to allow it (public remixing is opt-in elsewhere in the market, so default it to off).
2. The button carries the app's prompt (only if the owner allowed it) through `savePendingPrompt` and a `vb_pending_chip` with a new chip id for remixes (added to `CHIP_IDS` in `backend/lib/promptTags.js`), so the first build is tagged.
3. `deploy-server/promoBar.js` links to that route and keeps its utm tags. That file is served by the deploy service, so changing it is a separate deploy.
4. Events: view, click, first build, publish, return, joined by the subdomain in `utm_campaign` that sign-up already stores.

### Also not done

- The site has no Arabic, Turkish, Vietnamese or Indonesian interface, so those visitors see the chips and the prompt box direction in their language but every other word of the page in English. Adding those site languages is a larger change.
- Chip wording is not A/B tested; the chip order inside a set is fixed.
