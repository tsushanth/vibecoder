# Growth views: who comes, in which language, and do they build and return

Added by `backend/supabase/migrations/20261128000400_growth_views.sql` (needs `20261128000300_growth_signals.sql`). Run the
queries in the Supabase SQL editor (service role). Every view leaves out internal accounts (`users.is_internal`), so no email
pattern is needed. The data these read is described in `docs/analytics.md` ("Growth signals").

**Do not read these views until the two backfills have run** (the internal-account backfill and `node backend/scripts/backfill-prompt-lang.mjs --apply`; see "Operating the data"). Before that, internal accounts are still counted and every older project is `unknown` by prompt language.

**Order.** `20261128000200_vibebuild_spend_budget.sql` (cost guard) < `20261128000300_growth_signals.sql` < `20261128000400_growth_views.sql`. Apply 300 before the backend deploys; apply 400 only after the internal-account preview (`backend/supabase/backfill/20261128_growth_internal_preview.sql`) has been read, the backfills have run and `select version()` shows 15 or newer. The backend runs in report mode (cost guard and identity) from the first deploy.

**Requires PostgreSQL 15 or newer** (the views are `security_invoker`). Check before applying `20261128000400_growth_views.sql`:

```sql
select version();
select current_setting('server_version_num')::int >= 150000 as ok;   -- must be true
```

On an older server the migration stops at its first statement with a plain message and creates nothing; upgrade the project and apply it again.

Read them with a small-numbers rule: below about 30 people in a segment, a percentage is noise. Show the count next to it.

| view | one row per | answers |
|---|---|---|
| `vb_growth_users` | real person | the base: signup week, platform, locale, UI language (`ui_lang`: the language the app was showing), locale language, locale region, country |
| `vb_growth_projects` | project of a real person | status, prompt language and script, locale, country |
| `vb_growth_user_funnel` | real person | what they did: project, ready build, ready within 24 h, second project, second day, language of their first prompt |
| `vb_growth_funnel_by_segment` | (dimension, segment) | funnel by `country`, `locale`, `locale_lang`, `locale_region`, `prompt_lang`, `prompt_script`, `platform` |
| `vb_growth_activation_by_lang` | (dimension, segment) | share whose first build succeeded, and within 24 h, by language and country |
| `vb_growth_build_success_by_prompt_lang` | (prompt language, script) | ready vs failed builds, all time and last 28 days |
| `vb_growth_retention_cohorts` | (signup week, basis, language) | D1 / D7 / D30 return, exact day and day-or-later |

`unknown` = the value was not captured (before the migration, an old app, no edge country header, a project not yet tagged by the backfill). `no_project` = the person never
created a project, so there is no prompt language.

`prompt_lang` is an ISO 639-1 code, `und` (too little text to tell), or one of three Latin-letter buckets: `hi-Latn` = Hindi **or Urdu** typed in Latin letters (the two cannot be told apart that way), `bn-Latn` = Bengali typed in Latin letters, `und-Latn` = South Asian language in Latin letters, unsure which. Loanwords alone ("calculator app", "snake game") never decide a language.

## Queries

Funnel by country, biggest first:

```sql
select segment as country, signups, created_project, built_ready, built_ready_pct, second_project, second_project_pct
from vb_growth_funnel_by_segment where dimension = 'country' order by signups desc;
```

Funnel by the language people actually write in (their first prompt) and by device language, side by side:

```sql
select dimension, segment, signups, built_ready_pct, second_project_pct
from vb_growth_funnel_by_segment
where dimension in ('prompt_lang', 'locale_lang') and signups >= 5
order by dimension, signups desc;
```

Build success by prompt language (are some languages failing more?):

```sql
select prompt_lang, prompt_script, ready, failed, success_pct, ready_28d, failed_28d, success_pct_28d
from vb_growth_build_success_by_prompt_lang order by ready + failed desc;
```

Activation (first successful build) by language, with the 24 h rate:

```sql
select dimension, segment, signups, activated, activated_pct, activated_in_24h_pct
from vb_growth_activation_by_lang where signups >= 5 order by dimension, signups desc;
```

Retention by signup week, all people, then by language:

```sql
select signup_week, cohort_size, d1_eligible, d1_exact, d1_plus, d7_eligible, d7_exact, d7_plus, d30_eligible, d30_exact, d30_plus
from vb_growth_retention_cohorts where basis = 'all' order by signup_week desc;

select signup_week, lang, cohort_size, d1_plus, d1_eligible, d7_plus, d7_eligible
from vb_growth_retention_cohorts where basis = 'prompt_lang' and cohort_size >= 5 order by signup_week desc, cohort_size desc;
```

Pooled D1 / D7 / D30 by language over all cohorts (the weekly rows are too small to read alone):

```sql
select lang, sum(cohort_size) as people,
       sum(d1_plus)  as d1_back,  sum(d1_eligible)  as d1_of,  round(100.0 * sum(d1_plus)  / nullif(sum(d1_eligible), 0), 1)  as d1_pct,
       sum(d7_plus)  as d7_back,  sum(d7_eligible)  as d7_of,  round(100.0 * sum(d7_plus)  / nullif(sum(d7_eligible), 0), 1)  as d7_pct,
       sum(d30_plus) as d30_back, sum(d30_eligible) as d30_of, round(100.0 * sum(d30_plus) / nullif(sum(d30_eligible), 0), 1) as d30_pct
from vb_growth_retention_cohorts where basis = 'locale_lang' group by lang order by people desc;
```

How many people are still unlabelled (to see whether the capture works after the app release):

```sql
select count(*) filter (where locale is null) as no_locale, count(*) filter (where country is null) as no_country, count(*) as people
from vb_growth_users where created_at > now() - interval '14 days';
```

Events by language (the same labels on the event stream). Leave internal accounts out by joining `vb_growth_users`, **not** by reading
`props->>'internal'`: the backfill flags old accounts but never rewrites old events, so the prop is false or missing on history.

```sql
select e.props->>'prompt_lang' as prompt_lang, e.event, count(*)
from app_events e
join vb_growth_users u on u.user_id = e.user_id
where e.event in ('first_project', 'second_project', 'first_build_success', 'build_failed')
group by 1, 2 order by 1, 2;
```

## Definitions to keep in mind

* Retention counts a day as active when the person created a project that day or has an `app_open`, `login`, `build_started`,
  `tweak_started` or `publish` event. Project days exist for all history; events only since 2026-11-10 (`app_open` since
  2026-11-26), so older cohorts are a **lower bound**. `dN_exact` = active on day N after signup; `dN_plus` = active on day N or
  later (this is the "back D1+ / D7+ / D30+" the investigation report used). A cohort only counts people old enough to have had
  day N (`dN_eligible`).
* "Ready in 24 h" = a project created within 24 hours of signup that ended ready (the ready time is not stored).
* Country is stored only when two things are set on the API: `COUNTRY_HEADER` (the one header our own edge proxy fills with the country) and
  `EDGE_AUTH_SECRET`, and the proxy sends that secret in `X-Edge-Auth` with each request. The API is called at `vibecoder-api.fly.dev`
  directly today, so country stays `unknown` until a proxy exists. A bare `CF-IPCountry` (or any other) header from a client is ignored. `locale_region` (the region part of
  the device locale, e.g. `BR` in `pt-BR`) is available now and is a different thing: where the phone is set to, not where it is.
* `prompt_lang = 'und'` means the prompt had too little text to tell (for example "snake game"); the script is still known.
  Detection is local and approximate (see `backend/lib/promptLanguage.js`).
* Users, projects and events of a deleted account are deleted with it; these views then no longer include them.

## Operating the data

* Internal accounts: fill `vibebuild_internal_accounts` from a private copy of `backend/supabase/backfill/internal_allowlist.example.sql`
  (prefer the exact kinds; `email_contains` needs 6+ characters), run `20261128_growth_internal_preview.sql` and READ the list of addresses it
  would flag, then run `backend/supabase/backfill/20261128_growth_internal_backfill.sql`. The backfill changes `users.is_internal` only; old events keep their props. New accounts are flagged at signup from the same table and
  from the env lists (change the table, not secrets: a secret change restarts the app) `INTERNAL_ACCOUNT_USER_IDS`, `INTERNAL_ACCOUNT_EMAILS`, `INTERNAL_ACCOUNT_EMAIL_DOMAINS`, `INTERNAL_ACCOUNT_EMAIL_CONTAINS`.
* Prompt language for projects that already exist: `node backend/scripts/backfill-prompt-lang.mjs` (dry run) then `--apply`.
* Rollback: `backend/supabase/rollback/20261128000400_growth_views.down.sql`, then `20261128000300_growth_signals.down.sql` (copy the allowlist table first).
* Tests that execute the SQL on a throwaway Postgres: `npm run test:db` in `backend/` (skipped in `npm test`; in CI give `GROWTH_PG_TEST_URL` a service-container database).
