# Growth views: who comes, in which language, and do they build and return

Added by `backend/supabase/migrations/20261128000100_growth_views.sql` (needs `20261128000000_growth_signals.sql`). Run the
queries in the Supabase SQL editor (service role). Every view leaves out internal accounts (`users.is_internal`), so no email
pattern is needed. The data these read is described in `docs/analytics.md` ("Growth signals").

Read them with a small-numbers rule: below about 30 people in a segment, a percentage is noise. Show the count next to it.

| view | one row per | answers |
|---|---|---|
| `vb_growth_users` | real person | the base: signup week, platform, locale, locale language, locale region, country |
| `vb_growth_projects` | project of a real person | status, prompt language and script, locale, country |
| `vb_growth_user_funnel` | real person | what they did: project, ready build, ready within 24 h, second project, second day, language of their first prompt |
| `vb_growth_funnel_by_segment` | (dimension, segment) | funnel by `country`, `locale`, `locale_lang`, `locale_region`, `prompt_lang`, `prompt_script`, `platform` |
| `vb_growth_activation_by_lang` | (dimension, segment) | share whose first build succeeded, and within 24 h, by language and country |
| `vb_growth_build_success_by_prompt_lang` | (prompt language, script) | ready vs failed builds, all time and last 28 days |
| `vb_growth_retention_cohorts` | (signup week, basis, language) | D1 / D7 / D30 return, exact day and day-or-later |

`unknown` = the value was not captured (before the migration, an old app, no edge country header). `no_project` = the person never
created a project, so there is no prompt language.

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

Events by language (the same labels on the event stream):

```sql
select props->>'prompt_lang' as prompt_lang, event, count(*)
from app_events
where event in ('first_project', 'second_project', 'first_build_success', 'build_failed')
  and coalesce((props->>'internal')::boolean, false) = false
group by 1, 2 order by 1, 2;
```

## Definitions to keep in mind

* Retention counts a day as active when the person created a project that day or has an `app_open`, `login`, `build_started`,
  `tweak_started` or `publish` event. Project days exist for all history; events only since 2026-11-10 (`app_open` since
  2026-11-26), so older cohorts are a **lower bound**. `dN_exact` = active on day N after signup; `dN_plus` = active on day N or
  later (this is the "back D1+ / D7+ / D30+" the investigation report used). A cohort only counts people old enough to have had
  day N (`dN_eligible`).
* "Ready in 24 h" = a project created within 24 hours of signup that ended ready (the ready time is not stored).
* Country comes from an edge-proxy header. The API is called at `vibecoder-api.fly.dev` directly, which has no such header, so
  country stays `unknown` until the API sits behind a proxy that sets it (see the PR notes). `locale_region` (the region part of
  the device locale, e.g. `BR` in `pt-BR`) is available now and is a different thing: where the phone is set to, not where it is.
* `prompt_lang = 'und'` means the prompt had too little text to tell (for example "snake game"); the script is still known.
  Detection is local and approximate (see `backend/lib/promptLanguage.js`).
* Users, projects and events of a deleted account are deleted with it; these views then no longer include them.

## Operating the data

* Internal accounts: fill `vibebuild_internal_accounts` from a private copy of `backend/supabase/backfill/internal_allowlist.example.sql`,
  then run `backend/supabase/backfill/20261128_growth_internal_backfill.sql`. New accounts are flagged at signup from the same table and
  from the env lists `INTERNAL_ACCOUNT_USER_IDS`, `INTERNAL_ACCOUNT_EMAILS`, `INTERNAL_ACCOUNT_EMAIL_DOMAINS`, `INTERNAL_ACCOUNT_EMAIL_CONTAINS`.
* Prompt language for projects that already exist: `node backend/scripts/backfill-prompt-lang.mjs` (dry run) then `--apply`.
* Rollback: `backend/supabase/rollback/20261128000100_growth_views.down.sql`, then `20261128000000_growth_signals.down.sql`.
