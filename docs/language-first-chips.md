# Language-first starter chips and chip-versus-typed tagging

Status: built, tested, **off by default**. Two flags, both must be exactly the string `true`:

| Flag | Where | What it turns on |
|---|---|---|
| `NEXT_PUBLIC_LANGUAGE_FIRST` | web, **build time** (`flyctl deploy --build-arg NEXT_PUBLIC_LANGUAGE_FIRST=true` from `web/`) | the per-language chip row on the Create page and the landing page, the chip tap report, the `promptSource` / `chipId` fields on the build request, `dir="auto"` on the prompt box |
| `LANGUAGE_FIRST_ENABLED` | backend, runtime env | the `prompt_source`, `chip_id`, `prompt_lang` tags on a new build, the `prompt_source` and `prompt_lang` events, and the `POST /api/events/chip` route (404 while off) |

With both off, nothing is added to any request, event or page. The backend flag also tags builds from clients that never send anything new (Android, Telegram, SMS): their language is worked out from the prompt text, and a prompt that is exactly a known suggestion is labelled a chip.

## What this is for

A cheap demand test, not a feature. A visitor whose browser or site language has a set sees 3 to 4 plain app ideas in that language above the generic ideas: an order list, a price list, a booking page, a class schedule, and for Hindi a credit ledger and daily worker attendance. They are ideas to start from, not shop packs: no WhatsApp ordering, no payment rails, nothing the generator cannot deliver as a single offline page.

The signal is passive: a tap, then a build, a publish, a return. Nothing asks the person for a reply.

## The chips

Sets: English, Spanish (es-419), Portuguese (pt-BR), Indonesian, Hinglish (Hindi in Latin letters), Hindi (Devanagari), Arabic (right to left), Turkish, Vietnamese. Source of truth: `web/src/lib/localeChips.ts`. Ids are `<set>_<idea>`, for example `ptbr_orders`; `suggested` is any chip from the generic idea list and `template` a starter template card. The backend refuses any id it does not know (`backend/lib/promptTags.js`), and a test fails if the two lists drift.

Which set a visitor sees (`chipLocaleFor`):

1. Site language Spanish, Portuguese or Hindi: that set.
2. Any other non-English site language (French, German, Japanese, Chinese, Korean, Italian): none. Nobody sees English ideas under a French page.
3. English site language: the **first** browser language decides, because the site falls back to English for Arabic, Turkish, Vietnamese and Indonesian browsers. `hi-Latn` and `en-IN` get the Hinglish set. **The `en-IN` rule is an assumption, not evidence**: someone who prefers English there will see Hinglish chips; the per-chip tap share will show whether that is wrong.
4. A browser language with no set (Russian, Persian, ...): none.

Right to left: the Arabic row and its buttons carry `lang="ar" dir="rtl"`, so they read and wrap right to left on a left-to-right page, and the prompt box uses `dir="auto"` so a filled-in Arabic prompt aligns right. The strings contain no direction marks (a test checks).

### Strings that need native review

Every label, heading and prompt in `localeChips.ts` is a machine-assisted draft and has **not** been read by a native speaker. Do not call any of it native quality. Ask a native reader to check, per set: heading, 4 labels, 4 prompts (natural wording, the register of a small shop owner, no literal-translation feel, correct script and punctuation, and for Arabic the right-to-left rendering on a phone). Counts: en 1 heading + 4 labels + 4 prompts, es-419 1+4+4, pt-BR 1+4+4, id 1+4+4, Hinglish 1+4+4, Hindi 1+4+4, Arabic 1+4+4, Turkish 1+4+4, Vietnamese 1+4+4: **9 headings, 36 labels, 36 prompts**.

Known wording risks to look at first: es-419 is one set for all of Latin America and Spain (regional words such as "celular" will read as Latin American); pt-PT browsers get pt-BR; the Hinglish spelling is not standardised; Arabic is plain modern standard with no dialect.

## What is recorded

| Event | When | Props (closed lists only) |
|---|---|---|
| `chip_tapped` | a signed-in person taps a chip on the Create page (`POST /api/events/chip`) | `chip_id`, `lang` (the chip set's language code), `source` |
| `build_started` | a new build starts | the usual props plus `prompt_source`, `chip_id`, `prompt_lang` |
| `prompt_source` | same moment, written once per new build when the source is known | `prompt_source`, `chip_id`, `source` |
| `prompt_lang` | same moment, once per new build | `prompt_lang`, `source` |

`build_started` carries the same three props so a funnel needs no join; the two standalone events exist so each can be counted on its own. Delete either if it turns out to be redundant.

`prompt_source`: `chip` (the text is exactly the chip), `edited-chip` (a chip was tapped and the text changed but at least half of the chip's distinct words remain), `typed` (no chip, or the chip text was replaced). The web app works this out and sends it; the server believes it only for those three words and a known chip id. **A client that says nothing** (old Android, bots) gets `chip` only when its prompt is exactly a known suggestion (built-in, database, or a translated copy); otherwise the field is left **unset, not `typed`**, so an unrecognised chip tap is never counted as typing.

`prompt_lang`: script and stopword rules, no dependency and no model call (`detectPromptLang`): `en es pt fr de tr id vi hi hi-Latn ar fa ur he ru uk ko ja zh th`, `other` (Latin script, no stopword hit), `und` (no letters). Persian is any Arabic-script text with the letters pe, che, gaf or zhe, so Urdu written with pe is labelled `fa`. Short prompts with no stopword hit are `other`. Accuracy is a heuristic, about plus or minus 5 points on real prompts.

Never stored: the prompt, the chip text, the label, an email. The recorder drops any value that is not on a closed list (`backend/lib/appEvents.js`, `backend/lib/promptTags.js`).

For visitors who are not signed in (the landing page) there is no server event. A tap there is counted as the Gaugemint custom event `Chip Tap` with props `chip_id` and `lang`, and the chip travels with the prompt through sign-up (`vb_pending_chip`, same rules and 24-hour limit as the pending prompt), so the build that follows is still tagged.

## Reading the funnel

Unit: the creator's **first new build** (`build_kind = 'new'`), flag-on rows only (those that have a `prompt_lang` prop). Everything below counts creators, not projects.

```sql
with first_build as (
  select distinct on (user_id) user_id, created_at as t0,
         props->>'prompt_source' as src, props->>'chip_id' as chip, props->>'prompt_lang' as lang
  from app_events
  where event = 'build_started' and props->>'build_kind' = 'new' and props ? 'prompt_lang' and user_id is not null
  order by user_id, created_at
)
select coalesce(src, 'unknown') as src,                       -- chip | edited-chip | typed | unknown (client did not say)
       lang,
       count(*)                                          as first_builds,
       count(*) filter (where exists (select 1 from app_events e where e.user_id = f.user_id and e.event = 'build_ready'
                          and e.props->>'build_kind' = 'new' and e.created_at between f.t0 and f.t0 + interval '1 hour'))  as ready,
       count(*) filter (where exists (select 1 from app_events e where e.user_id = f.user_id and e.event = 'publish'
                          and e.created_at >= f.t0 and e.created_at < f.t0 + interval '7 days'))                            as published_7d,
       count(*) filter (where exists (select 1 from app_events e where e.user_id = f.user_id
                          and e.event in ('app_open', 'build_started', 'tweak_started', 'publish')
                          and e.created_at >= f.t0 + interval '1 day' and e.created_at < f.t0 + interval '8 days'))         as returned_7d
from first_build f
where f.t0 < now() - interval '8 days'                      -- the return window must be fully observed
group by 1, 2 order by 3 desc;
```

Taps: `select props->>'chip_id', props->>'lang', count(*), count(distinct user_id) from app_events where event = 'chip_tapped' group by 1, 2;` plus the Gaugemint `Chip Tap` event for visitors who had not signed in. Tap share of first builds is the `chip` plus `edited-chip` rows over all rows that have a source. A tap that never leads to a build shows as taps minus first builds started with that chip id.

Caveats that change how to read it:

- **Build-ready and publish are not keyed by project.** The join is by person and time, so a person who builds twice within the hour can be matched to the wrong build. Use first builds only, as above, and read `ready` as "a new build became ready within an hour".
- **Chips are a self-selected group.** People who tap a chip may differ from people who type. Chip versus typed is an association, not an effect. Do not randomise or read it as causal.
- **`unknown`** is every client that did not report a source and typed something that is not a known suggestion. Do not fold it into typed.
- A chip tapped on the Create page by someone who then typed something unrelated is `typed`, with the tap recorded in `chip_tapped` only.
- Launch or traffic-source changes move every row at once. Compare chip and typed over the same weeks.

### How much data it takes

Let N be new creators a month and s the share of first builds that start from a chip (what this measures). The chip arm collects N x s creators a month; the typed arm is the rest.

Precision of the share itself (95 percent interval half-width, in percentage points) for n first builds:

| n first builds | share 5% | 10% | 20% | 40% |
|---|---|---|---|---|
| 20 | 9.6 | 13.1 | 17.5 | 21.5 |
| 50 | 6.0 | 8.3 | 11.1 | 13.6 |
| 100 | 4.3 | 5.9 | 7.8 | 9.6 |
| 200 | 3.0 | 4.2 | 5.5 | 6.8 |

If no first build in n comes from a chip, the true share is below about 3 / n at 95 percent (under 6 percent at n = 50).

Creators needed per arm to tell two rates apart (equal arms, 5 percent two-sided, 80 percent power): 20% vs 60% needs 24; 20% vs 50% needs 40; 20% vs 40% needs 83; 30% vs 50% needs 95; 15% vs 30% needs 122; 20% vs 35% needs 140. With a small chip arm the chip side needs roughly 0.6 of those numbers.

Months until the chip arm reaches 25 or 60 creators:

| N new creators a month | s = 5% | s = 10% | s = 20% |
|---|---|---|---|
| 25 | 20 / 48 | 10 / 24 | 5 / 12 |
| 50 | 10 / 24 | 5 / 12 | 2.5 / 6 |
| 100 | 5 / 12 | 2.5 / 6 | 1.2 / 3 |
| 200 | 2.5 / 6 | 1.2 / 3 | 0.6 / 1.5 |

What follows: at a few dozen new creators a month, **the share (how many first builds start from a chip) and a count of chip-started builds that reach publish and return are readable in weeks; a chip-versus-typed difference in publish or return rate is only readable if it is very large (for example 20% against 60%), and per language only the biggest languages have enough first builds at all.** Report counts and intervals, not winners, and decide on counts that are agreed in advance (for example "at least k distinct creators finish and publish a chip-started app in one language").

## Not built here (specs)

### Android

The Create screen's chips live in Kotlin (`CreateViewModel`, `SuggestionChips`, `TemplateRow`) and the server (`/api/projects/suggestions?lang=`), so adding them is not a resource-only edit and is left as a spec:

1. Send `promptSource` (`chip`, `edited-chip`, `typed`) and `chipId` (`suggested`, `template`, or a set id) in the `/generate` body, with the same rules as `lib/promptSource.ts`: remember the tapped chip's exact text, compare at Build.
2. Either port the nine sets as string resources (one `chip_<set>_<idea>_label` and `_prompt` pair per chip, plus a heading, selected by the same first-language rule) or serve them from the backend: when `LANGUAGE_FIRST_ENABLED` is on, `GET /api/projects/suggestions?lang=<code>` prepends the set for that language with `chipId` on each item. The server option needs one catalog copy on the backend and no app update to change wording.
3. POST `/api/events/chip` on a tap.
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
