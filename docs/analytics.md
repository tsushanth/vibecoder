# Usage events and retention queries

VibeBuild writes first-party usage events to the `app_events` table (migration `backend/supabase/migrations/20261110000000_app_events.sql`).
There is no third-party SDK behind it. Run the queries below in the Supabase SQL editor (service role); the table has row level
security on and no policies, so the browser and the mobile apps cannot read or write it.

## What is stored

One row per event: `id`, `user_id` (the existing user id, nullable), `anon_id` (reserved, not written yet), `event`, `props`, `created_at`.

| event | written when | props |
|---|---|---|
| `signup_completed` | a new account row is created (`POST /api/auth/register`, or the first signed-in write request of an account that has none, `backend/lib/ensureUserRow.js`) | `source` |
| `login` | a signed-in person registers again, at most once per 30 minutes per person. The web app registers on every page load with a session, so this is the closest server-side signal to "opened the app". Android registers at every start only from app 2.7.5. Use `app_open` (below) for opens on both. | `source` |
| `build_started` | a build was accepted (rate limits passed) | `source`, `build_kind` (`new`, `retry`), `prompt_length_bucket`, `plan_step_skipped` (true when no plan was requested in the last 30 minutes; `new` builds only) |
| `build_ready` | the worker returned a finished build | `duration_ms` (start to ready), `source`, `build_kind`, `uses_backend` (the app signs people in or keeps records on the platform; yes or no, absent if the bundle could not be read) |
| `build_failed` | any path that marks a build failed, including the stuck-build sweep | `error_code` (`DISPATCH_ERROR`, `WORKER_ERROR`, `NO_RESULT`, `TIMEOUT_STUCK`, `RETRY_EXHAUSTED`, `UNKNOWN`), `status` (worker HTTP status when there is one), `duration_ms`, `source`, `build_kind` |
| `build_refused` | the API answered 4xx or 5xx to a build, retry, tweak or fork that named a user, so nothing was built (`backend/lib/buildRefusal.js`). Each one also sends a `build_refused` report to the failure reporter. | `reason` (list in `backend/lib/refusalReasons.js`), `build_kind` (`new`, `retry`, `tweak`, `fork`), `status`, `source` |
| `tweak_started`, `tweak_ready`, `tweak_failed` | a change request to an existing app | `duration_ms`, `error_code` (`WORKER_ERROR`, `WORKER_HTTP`, `NO_RESULT`, `TIMEOUT`, `UNKNOWN`), `status`, `source`, `prompt_length_bucket` (started only) |
| `publish`, `unpublish`, `project_deleted` | the matching action succeeded | `source` |
| `rate_limited` | HTTP 429 | `cap` (`hourly_generation`, `daily_generations`, `tweaks_per_project`, `plan_hourly`, `worker_busy`, `worker_quota`), `status`, `source` |
| `paywall_or_cap_shown` | a plan-tier refusal (HTTP 403 with a required tier) on tweak, private save or fork. While everything is free this should be rare. | `cap` (`tweak_tier`, `private_tier`, `fork_tier`), `status`, `source` |
| `app_open` | a signed-in person's first API request of a UTC day, from the verified token (`backend/lib/activity.js`; at most one row per person per day, from 2026-11-26). Polls, webhooks, the token upload and account deletion do not count. | `source`, `app_version` (Android only) |
| `push_token_registered` | the Android app stored its device token (once per person, day and permission state) | `source`, `notifications_enabled` (from the next Android release), `app_version` |
| `push_result` | one "ready" or "did not finish" notice for a person without an iPhone token: what happened | `push_kind` (`build_ready`, `build_failed`, `other`), `push_outcome` (`sent` = accepted by FCM, `no_token`, `not_configured`, `unregistered`, `failed`), `source` = the platform they signed up on |
| `push_opened` | a notification was tapped (`POST /api/events/push-open`, from the next Android release) | `push_kind`, `source` |
| `account_deleted` | an account was deleted. Written without `user_id`. | `source` |
| `first_build_survey` | the one-question prompt after a person's first ready build (web) | `choice` (`game_or_fun`, `personal_tool`, `work_or_business`, `learning`, `just_trying`, `something_else`, `dismissed`), `source` |
| `promo_impression`, `promo_tap`, `promo_dismiss` | the Android app showed / the person tapped / dismissed a Telegram promotion (`POST /api/events/promo`, signed-in only; needs the app release after 2.7.2). See `docs/channels-metrics.md` | `surface` (`banner`, `create_card`, `post_build`, `account_row`), `lang` (two letters), `source` |
| `question_shown`, `question_option_chosen`, `question_free_text`, `question_abandoned` | a new build came back as a question; what became of it (abandoned: unanswered for a day) | `source`, `option_count`, `option_index`, `count` |
| `answer_shown` | a greeting or a question was answered in words; nothing was built or changed | `source`, `build_kind` (`new`, `tweak`), `duration_ms` |
| `notes_sent` | a finished build or change went out with the builder's notes to a client that can show them | `source`, `build_kind`, `unchanged` |
| `first_build_completed`, `publish_prompt_shown`, `publish_prompt_tapped`, `tweak_prompt_shown`, `tweak_prompt_tapped`, `tweak_submitted` | the first ready build (server); the next-step card and the next-day reminder (app, `POST /api/events/next-step`); a change request accepted (server). Details and queries: `docs/first-build-next-step.md`. | `via`, `category`, `slot`, `build_kind`, `source`; `tweak_submitted` also `fix_request` (yes or no: the change read as a repair, `backend/lib/fixRequest.js`; the words are not stored) |
| `first_project`, `second_project` | sent when a build finishes READY: the person's first / second project that built. Only generated projects count (`projects.growth_origin` `generate`, or unmarked rows from before the marker); failed or unfinished builds, forks (`fork`) and saved bundles (`save`) do not. Once per person (unique index `app_events_milestone_once`). Only for a person who proved who they are when the build started | `source`, `build_kind`, `duration_ms`, growth props |
| `first_build_success` | the same moment as `first_project`: the person's first build that finished ready | `source`, `build_kind`, `duration_ms`, growth props |

**Growth props** (added to `signup_completed`, `build_started`, `build_ready`, `build_failed` and the milestones; `locale`, `country`
and `internal` ride on EVERY event of a signed-in person, whatever its name, looked up from the person's row and cached for ten minutes): `ui_lang` (signup only), `locale` (BCP-47, e.g. `pt-BR`), `country` (two
letters), `internal` (true for our own and test accounts), `prompt_lang` (ISO 639-1 or `und`) and `prompt_script` (`latin`, `cyrillic`,
`arabic`, `devanagari`, `cjk`, ...). The "signup" event is `signup_completed`; "build_failed" already existed.

`source` is `web`, `android`, `ios` or `api` (anything else). It comes from the request's user agent or `X-Client-Platform` header.

What is never stored: prompt text, tweak text, email addresses, error messages, project ids or titles, IP addresses, any precise location (the country is a two-letter code and nothing finer). The allow-list is
enforced in `backend/lib/appEvents.js` (an unknown event is dropped; every prop passes a per-key validator, so free text cannot be
stored even if a caller passes it). When an account is deleted its events are deleted too (best effort), and the `account_deleted`
row that remains carries no user id.

Limits to keep in mind when reading numbers:

- Events exist only from the day the migration and the API release went live. Cohorts from before that day have no history; the retention queries start at the first event.
- Writes are fire and forget with a 2 second timeout and a cap on pending inserts. Under a database outage events are dropped, not retried, so counts are a slight under-estimate.
- `build_started` has no project id, so a build's outcome is matched to a start by order per person (see query 2), not by id. Two builds running at once for one person can swap outcomes.
- Test and owner accounts are excluded in the queries by an email pattern, as in the retention report. Adjust the pattern if you add more.

## Did behaving like a collaborator work

Before and after numbers (outside creators only, counts only, read-only): first builds followed by an edit or a publish within a day
and within a week, questions asked and abandoned, messages answered without a build, what people did after the builder's notes,
and "fix it" changes. "Before" is 2026-11-10 to 2026-12-04 08:00 UTC unless `--from` / `--cutover` say otherwise. Store ratings come
from the Play reports and need the reporting service account file on this machine (PLAY_REPORT_KEY, PLAY_REPORT_BUCKET).

```bash
scripts/growth/collaborator-report.sh                       # both parts
flyctl ssh console -a vibecoder-api -C "node /app/scripts/collaborator-report.mjs --history"
node scripts/growth/play-ratings.mjs --key <service account json> --bucket <report bucket>
```

Read with care: samples are small; deleted apps are gone from the tables; "fix it" is a word list, not a judgement; the screens that
show answers and notes reach a person only once their app version or the website carries them.

## Do new creators come back (the measure for return work)

A new creator is a new real account that built, changed or published something on its signup day (UTC).
Came back the next day: activity on signup day + 1. After a week: activity on any of days 7 to 13 (comparable between cohorts);
`d7plus` (any day from 7 on) is also shown but grows with cohort age. A day is only counted once it is over.

Two series. **acted** (build, change, publish) has history since 2026-11-10 and is the one to compare with the baseline.
**opened or acted** adds `app_open` and `login`: complete only for people who signed up from 2026-11-26, when opens started
to be recorded for both web and Android, so a rise in it against older cohorts is partly better counting.

```sql
with params as (select date '2026-11-10' as events_start, date '2026-11-26' as opens_start),
cohort as (  -- real accounts with a VibeBuild row, signed up since usage events began
    select u.user_id, (u.created_at at time zone 'utc')::date as d0
    from public.users u
    join auth.users a on a.id::text = u.user_id, params p
    where (u.created_at at time zone 'utc')::date >= p.events_start
      and coalesce(a.email, '') !~* '(sushanth|puzzleverse|kreativekoala|supravoice|sendsmiles|calldesk\.tech|example\.com|vbtest|(^|[^a-z])test([^a-z]|$)|\.[0-9]{5}@gmail|cloudtestlabaccounts)'
      and lower(coalesce(a.email, '')) not in (select lower(email) from public.simplyapply_admins)
),
act as (
    select user_id, (created_at at time zone 'utc')::date as day,
           event in ('build_started','tweak_started','publish') as acted
    from public.app_events
    where user_id is not null and event in ('build_started','tweak_started','publish','login','app_open')
),
per as (
    select c.user_id, c.d0, c.d0 > p.opens_start - 1 as opens_measured,
        exists (select 1 from act a where a.user_id = c.user_id and a.acted and a.day = c.d0) as creator,
        exists (select 1 from act a where a.user_id = c.user_id and a.acted and a.day = c.d0 + 1) as d1_acted,
        exists (select 1 from act a where a.user_id = c.user_id and a.day = c.d0 + 1) as d1_any,
        exists (select 1 from act a where a.user_id = c.user_id and a.acted and a.day between c.d0 + 7 and c.d0 + 13) as w2_acted,
        exists (select 1 from act a where a.user_id = c.user_id and a.day between c.d0 + 7 and c.d0 + 13) as w2_any,
        exists (select 1 from act a where a.user_id = c.user_id and a.acted and a.day >= c.d0 + 7) as later_acted
    from cohort c, params p
),
today as (select (now() at time zone 'utc')::date as d)
select g.grp,
    count(*) filter (where creator)                                         as creators,
    count(*) filter (where creator and d0 + 1 < t.d)                        as d1_eligible,
    count(*) filter (where creator and d0 + 1 < t.d and d1_acted)           as d1_back_acted,
    count(*) filter (where creator and d0 + 1 < t.d and d1_any)             as d1_back_opened_or_acted,
    count(*) filter (where creator and d0 + 7 < t.d)                        as d7_eligible,
    count(*) filter (where creator and d0 + 7 < t.d and later_acted)        as d7plus_back_acted,
    count(*) filter (where creator and d0 + 13 < t.d)                       as week2_eligible,
    count(*) filter (where creator and d0 + 13 < t.d and w2_acted)          as week2_back_acted,
    count(*) filter (where creator and d0 + 13 < t.d and w2_any)            as week2_back_opened_or_acted
from per
cross join today t
cross join lateral (values ('all since 2026-11-10'), (case when opens_measured then 'signed up since opens are counted' else 'signed up before' end)) g(grp)
group by g.grp
order by g.grp;
```

Baseline on 2026-11-26, before any change shipped (all since 2026-11-10: 38 new creators):

| | back / eligible |
|---|---|
| next day, acted | 9 / 35 (26%) |
| next day, opened or acted (Android opens mostly not recorded) | 10 / 35 (29%) |
| any day from 7 on, acted | 0 / 21 |
| days 7 to 13, acted | 0 / 3 |

Weekly cohorts are tens of people, so a change of a few points is noise.

## Visits to published apps

Table `vibebuild_app_visits` (`project_id`, `day`, `visits`), one number per published app per UTC day, from 2026-11-26.
Written by the deploy server when a published page runs in a visible browser tab (`deploy-server/visits.js`): bots, framed
thumbnails, views inside the VibeBuild app and the creator's own browser (after opening the app from VibeBuild) are left out,
and the same browser counts once per 30 minutes. A creator on another device, or who types the address without ever opening
the app from VibeBuild, is counted. No visitor data is stored. `projects.play_count` is unrelated and still mixes all of these.

```sql
select v.day, count(*) as apps_visited, sum(v.visits) as visits, count(distinct p.creator_id) as creators
from vibebuild_app_visits v join projects p on p.id = v.project_id
group by 1 order by 1 desc limit 30;
```

## Visitor analytics inside published apps

Migration `20261216000000_app_visitor_analytics.sql`. Same beacon and same exclusions as the visit count above, plus a visitor id:
a random 32-hex value the page keeps in localStorage (`__vb_vid`) on the app's own address. The database keeps only
`sha256(project_id:id)` (first 32 hex), so one browser has unrelated hashes in different apps; hashes are deleted 90 days after the
last visit (opportunistically, inside `vibebuild_record_app_view`).
- `vibebuild_app_traffic_daily` (`project_id`, `day`, `pageviews`, `visitors`, `returning_visitors`): every counted page load is a
  page view (cap 300 per address per app per day); `visitors` is distinct hashes that day; `returning_visitors` those first seen on
  an earlier day. Pages cached before the id existed send no id: page views only.
- `vibebuild_app_visitors` (`project_id`, `visitor_hash`, `first_day`, `last_day`).
- `vibebuild_app_event_daily` (`project_id`, `day`, `event`, `count`): `window.vibeTrack("name")` (also `vibe.track` when the SDK is
  on the page), POST `/__vb/event`. Name only (`[a-z0-9_-]{1,40}`), at most 50 names per app per day, 500 events per address per
  app per day, 100 per page load.
- Read: `GET /api/projects/:id/analytics?days=7|30|90` (creator only, RPC `vibebuild_app_analytics`), shown at the top of the web
  Data panel. Metrics `pageviews`, `visitors`, `returning`, `signups` (new rows in `platform.end_users` for the app's published
  names), each as totals plus a daily series; the window totals for visitors and returning are distinct over the window.

## Exported Android apps (APKs)

Migration `20261217000200_apk_usage.sql`. An exported APK loads its pages from inside the APK, so the visit beacon above never fires.
- Opens: the API adds a script to the bundle's root `index.html` before the build worker packs it (`backend/lib/apkUsage.js`,
  `withApkPing`), so the legacy shell and the Capacitor shell both carry it; nothing changes on the build box. First open makes a random
  32-hex install id in the WebView's localStorage (`__vb_iid`); a few seconds after start, at most once per UTC day (`__vb_iid_day`,
  set only once the post went out), it sends a no-cors `POST https://vibecoder-api.fly.dev/api/apk/open` with `p=<project id>&i=<id>`.
  Offline or blocked: nothing, next open retries. `APK_OPEN_PING=off` on vibecoder-api stops adding it to new exports.
- `vibebuild_app_installs` (`project_id`, `install_hash` = first 32 hex of `sha256(project_id:apk:id)`, `first_day`, `last_day`;
  deleted 180 days after the last open) and `vibebuild_app_apk_daily` (`project_id`, `day`, `installs` = first opens, `opens` =
  distinct installs that opened that day, `downloads`). Cap: 300 opens per address per app per day (in-memory keyed digest).
- Downloads: every APK file the API hands out. The link form now returns `/api/apk/download/<signed token>` (HMAC with
  `INTERNAL_SECRET`, same 10-minute life), which counts once per link and redirects to a fresh 60-second storage link; the inline
  form counts on delivery. These are the creator's own downloads: nobody else gets an APK from us, so installs on other phones show
  up only as installs/opens.
- Read: the `apk` block of `GET /api/projects/:id/analytics` (RPC `vibebuild_app_apk_usage`): totals `installs`, `active` (distinct
  installs that opened in the window), `opens`, `downloads`. Shown under Visitors in the web Data panel and the Android Visitors card.
- Only exports made after this ships carry the script. Exports whose app has a Content-Security-Policy without
  `connect-src https://vibecoder-api.fly.dev` will not report.

## Notices

```sql
select (created_at at time zone 'utc')::date as day, props->>'source' as platform, props->>'push_kind' as kind,
       props->>'push_outcome' as outcome, count(*) as notices, count(distinct user_id) as people
from app_events where event = 'push_result' group by 1,2,3,4 order by 1 desc, 2,3,4;
```

`sent` means FCM accepted it, not that the phone showed it: Android 13 and later shows nothing without the notification
permission (`push_token_registered.notifications_enabled`). Taps are `push_opened`.

## Outcome checks (for the scheduled failure reporter)

Builds and tweaks in the last 24 hours, refusals included. `alert` is true on any refusal caused by us, any build stuck for more
than 30 minutes, 3 or more attempts with no success, or under 60% success with 5 or more attempts. Forks are counted only as
refusals (a successful fork writes no build event).

```sql
with ev as (
  select e.event, e.props->>'reason' as reason, e.props->>'build_kind' as kind
  from app_events e
  where e.created_at > now() - interval '24 hours'
    and e.event in ('build_started','build_ready','build_failed','build_refused','tweak_started','tweak_ready','tweak_failed')
    and not exists (select 1 from auth.users a where a.id::text = e.user_id and a.email ilike any (array['%sushanth%','%puzzleverse%','%kreativekoala%','%sendsmiles%','%test%']))
), n as (
  select
    count(*) filter (where event in ('build_started','tweak_started') or (event = 'build_refused' and kind is distinct from 'fork')) as attempts,
    count(*) filter (where event in ('build_ready','tweak_ready')) as succeeded,
    count(*) filter (where event in ('build_failed','tweak_failed')) as failed,
    count(*) filter (where event = 'build_refused') as refused,
    count(*) filter (where event = 'build_refused' and reason in ('no_account_row','save_failed','server_error','worker_timeout','repo_init_failed','no_bundle')) as refused_by_fault,
    coalesce(string_agg(distinct kind || ':' || reason, ', ') filter (where event = 'build_refused'), '') as refusal_reasons
  from ev
), s as (
  select count(*) as stuck from projects
  where status = 'building' and creation_method in ('ai_generated','telegram')
    and created_at between now() - interval '24 hours' and now() - interval '30 minutes'
)
select n.*, s.stuck,
  (n.refused_by_fault >= 1 or s.stuck >= 1 or (n.attempts >= 3 and n.succeeded = 0) or (n.attempts >= 5 and n.succeeded < 0.6 * n.attempts)) as alert
from n, s;
```

Accounts that use VibeBuild but have no `users` row (every build would be refused until a write request or a register creates it).
The Supabase project is shared with another product, so only accounts with VibeBuild events are counted.

```sql
select count(*) as accounts_without_row, count(*) >= 1 as alert
from auth.users a
where a.created_at between now() - interval '7 days' and now() - interval '30 minutes'
  and a.email not ilike all (array['%sushanth%','%puzzleverse%','%kreativekoala%','%sendsmiles%','%test%'])
  and exists (select 1 from app_events e where e.user_id = a.id::text)
  and not exists (select 1 from public.users u where u.user_id = a.id::text);
```

## 0. Funnel by signup week (signed up, started a build, got a ready build, published)

```sql
with first_event as (select coalesce(min(created_at)::date, current_date) as d from app_events),
cohort as (
  select u.user_id::text as user_id, date_trunc('week', u.created_at)::date as signup_week
  from users u, first_event f
  where u.created_at::date >= f.d
    and coalesce(u.email, '') !~* 'vbtest|puzzleverseai|sushanth|kreativekoala|owner'
),
per_user as (
  select c.*,
    exists (select 1 from app_events e where e.user_id = c.user_id and e.event = 'build_started') as started,
    exists (select 1 from app_events e where e.user_id = c.user_id and e.event = 'build_ready')   as ready,
    exists (select 1 from app_events e where e.user_id = c.user_id and e.event = 'publish')       as published
  from cohort c
)
select signup_week,
       count(*)                          as signups,
       count(*) filter (where started)   as started_a_build,
       count(*) filter (where ready)     as got_a_ready_build,
       count(*) filter (where published) as published
from per_user
group by 1
order by 1;
```

## 1. D1 / D7 / D30 by signup week

Return means: any activity event on exactly day 1 / 7 / 30 after the signup day (UTC calendar days). Only people whose day N has already
passed are counted in that column's denominator. Activity is `login`, `build_started`, `tweak_started` or `publish`. Because `login` is a
web-only signal, run it twice if you want to compare platforms: once as written, once with `'login'` removed from the list (builds,
tweaks and publishes only, which both clients produce).

```sql
with first_event as (select coalesce(min(created_at)::date, current_date) as d from app_events),
cohort as (
  select u.user_id::text as user_id,
         date_trunc('week', u.created_at)::date as signup_week,
         u.created_at::date as signup_day
  from users u, first_event f
  where u.created_at::date >= f.d
    and coalesce(u.email, '') !~* 'vbtest|puzzleverseai|sushanth|kreativekoala|owner'
),
activity as (
  select distinct user_id, created_at::date as day
  from app_events
  where user_id is not null
    and event in ('login', 'build_started', 'tweak_started', 'publish')   -- drop 'login' for a cross-platform view
),
per_user as (
  select c.*,
    exists (select 1 from activity a where a.user_id = c.user_id and a.day = c.signup_day + 1)  as d1,
    exists (select 1 from activity a where a.user_id = c.user_id and a.day = c.signup_day + 7)  as d7,
    exists (select 1 from activity a where a.user_id = c.user_id and a.day = c.signup_day + 30) as d30
  from cohort c
)
select signup_week,
       count(*) as signups,
       count(*) filter (where signup_day + 1 <= current_date)  as d1_eligible,
       count(*) filter (where d1)                              as d1_back,
       round(100.0 * count(*) filter (where d1)  / nullif(count(*) filter (where signup_day + 1  <= current_date), 0), 1) as d1_pct,
       count(*) filter (where signup_day + 7 <= current_date)  as d7_eligible,
       count(*) filter (where d7)                              as d7_back,
       round(100.0 * count(*) filter (where d7)  / nullif(count(*) filter (where signup_day + 7  <= current_date), 0), 1) as d7_pct,
       count(*) filter (where signup_day + 30 <= current_date) as d30_eligible,
       count(*) filter (where d30)                             as d30_back,
       round(100.0 * count(*) filter (where d30) / nullif(count(*) filter (where signup_day + 30 <= current_date), 0), 1) as d30_pct
from per_user
group by 1
order by 1;
```

## 2. First-build outcome vs return

For each person: their first `build_started`, then the first `build_ready` or `build_failed` at or after it (`no_outcome` when neither
arrived, for example the build is still running, was abandoned, or the event was dropped). Returned = any activity event on a later UTC
calendar day within 7 days of the first-build day. Only people who signed up after events began (so the first build seen really is their first) and whose 7 days have passed are counted. Change `7` for another window.

```sql
with first_build as (
  select user_id, min(created_at) as started_at
  from app_events
  where event = 'build_started' and user_id is not null
  group by 1
),
outcome as (
  select f.user_id, f.started_at,
         coalesce((
           select e.event from app_events e
           where e.user_id = f.user_id and e.event in ('build_ready', 'build_failed') and e.created_at >= f.started_at
           order by e.created_at limit 1
         ), 'no_outcome') as first_outcome
  from first_build f
  where exists (   -- people who signed up after events began (their first build is then really their first), minus test accounts
    select 1 from users u
    where u.user_id::text = f.user_id
      and u.created_at >= (select min(created_at) from app_events)
      and coalesce(u.email, '') !~* 'vbtest|puzzleverseai|sushanth|kreativekoala|owner'
  )
),
activity as (
  select distinct user_id, created_at::date as day
  from app_events
  where user_id is not null and event in ('login', 'build_started', 'tweak_started', 'publish')
)
select o.first_outcome,
       count(*) as people,
       count(*) filter (where exists (
         select 1 from activity a
         where a.user_id = o.user_id and a.day > o.started_at::date and a.day <= o.started_at::date + 7
       )) as returned_within_7d,
       round(100.0 * count(*) filter (where exists (
         select 1 from activity a
         where a.user_id = o.user_id and a.day > o.started_at::date and a.day <= o.started_at::date + 7
       )) / count(*), 1) as pct_returned
from outcome o
where o.started_at::date + 7 <= current_date
group by 1
order by 2 desc;
```

## 3. Build duration percentiles

Start to ready, in seconds. By week and by source; the same for failed builds is the second query (how long people waited before the failure).

```sql
select date_trunc('week', created_at)::date as week,
       props->>'source' as source,
       count(*) as builds,
       round((percentile_cont(0.5)  within group (order by (props->>'duration_ms')::numeric) / 1000)::numeric, 1) as p50_s,
       round((percentile_cont(0.9)  within group (order by (props->>'duration_ms')::numeric) / 1000)::numeric, 1) as p90_s,
       round((percentile_cont(0.95) within group (order by (props->>'duration_ms')::numeric) / 1000)::numeric, 1) as p95_s,
       round((max((props->>'duration_ms')::numeric) / 1000)::numeric, 1) as max_s
from app_events
where event = 'build_ready' and props ? 'duration_ms'
group by 1, 2
order by 1, 2;
```

```sql
select date_trunc('week', created_at)::date as week,
       props->>'error_code' as error_code,
       count(*) as failed,
       round((percentile_cont(0.5) within group (order by (props->>'duration_ms')::numeric) / 1000)::numeric, 1) as median_wait_s
from app_events
where event = 'build_failed' and props ? 'duration_ms'
group by 1, 2
order by 1, 3 desc;
```

## 4. Error code breakdown (and the failure rate)

```sql
select date_trunc('week', created_at)::date as week,
       props->>'error_code' as error_code,
       props->>'status'     as worker_http_status,
       props->>'source'     as source,
       count(*)             as failures,
       count(distinct user_id) as people
from app_events
where event = 'build_failed'
group by 1, 2, 3, 4
order by 1 desc, 5 desc;
```

```sql
-- Failure rate and how often people hit a limit, by week
select date_trunc('week', created_at)::date as week,
       count(*) filter (where event = 'build_started') as started,
       count(*) filter (where event = 'build_ready')   as ready,
       count(*) filter (where event = 'build_failed')  as failed,
       round(100.0 * count(*) filter (where event = 'build_failed')
             / nullif(count(*) filter (where event in ('build_ready', 'build_failed')), 0), 1) as failed_pct,
       count(*) filter (where event = 'rate_limited')  as rate_limited,
       count(*) filter (where event = 'paywall_or_cap_shown') as plan_gate_shown
from app_events
group by 1
order by 1 desc;
```

```sql
-- Which limit was hit
select props->>'cap' as cap, event, count(*) as times, count(distinct user_id) as people
from app_events
where event in ('rate_limited', 'paywall_or_cap_shown')
group by 1, 2
order by 3 desc;
```

## 5. First-build survey: choice distribution

`dismissed` means the person closed the prompt without answering. The response rate compares answers with people who got a first ready build
(web only, since only the web app asks; Android builds are in the denominator unless you filter on `source`).

```sql
select props->>'choice' as choice,
       count(*) as people,
       round(100.0 * count(*) / sum(count(*)) over (), 1) as pct_of_responses
from app_events
where event = 'first_build_survey'
group by 1
order by 2 desc;
```

```sql
select count(*) filter (where choice is not null and choice <> 'dismissed') as answered,
       count(*) filter (where choice = 'dismissed')                          as dismissed,
       count(*)                                                              as ready_web_builders,
       round(100.0 * count(*) filter (where choice is not null) / nullif(count(*), 0), 1) as asked_and_handled_pct
from (
  select r.user_id, s.props->>'choice' as choice
  from (select distinct user_id from app_events where event = 'build_ready' and props->>'source' = 'web') r
  left join app_events s on s.user_id = r.user_id and s.event = 'first_build_survey'
) t;
```

## Housekeeping

- Rollback of the table: `drop table if exists app_events;` (the API keeps working; it backs off for a minute and warns once).
- To stop writing without a release: set the Fly secret `APP_EVENTS_ENABLED=false` on `vibecoder-api`.
- The Replitor database is shared with another product; the migration only creates `app_events`.

## Growth signals (locale, country, prompt language, internal accounts)

Migration `20261218000300_growth_signals.sql`; views and queries in `docs/growth/README.md`. Additive: the API works with or without it.

| where | column | what | how it gets there |
|---|---|---|---|
| `users` | `locale` | BCP-47 tag of the device or browser (language[-script][-region]; Unicode extensions and variants are dropped), first value seen, never overwritten | `locale` field in `POST /api/auth/register`, else the `X-App-Locale` header, else `Accept-Language` (browsers send it already) |
| `users` | `ui_language` | the language the app was showing (the in-app picker), first value seen | `uiLanguage` field next to `locale` in the same requests (or `X-App-Ui-Language`) |
| `users` | `country` | two-letter ISO code, first value seen | the one header named in `COUNTRY_HEADER`, and only when the request also carries `EDGE_AUTH_SECRET` in `X-Edge-Auth` (our own edge proxy). Any other country header is ignored. The IP address is never read or stored |
| `users` | `is_internal` | our own or test account | env lists `INTERNAL_ACCOUNT_*` and the table `vibebuild_internal_accounts`; set at signup, by the backfill file for old rows, never cleared by code |
| `projects` | `locale`, `country` | copied from the request that created the project, else from the user row | at creation, best effort |
| `projects` | `growth_origin` | `generate`, `save` or `fork`: where the row came from, so forks and saved bundles are not counted as someone's first project | written with the other project tags at creation |
| `projects` | `prompt_lang`, `prompt_script` | language (ISO 639-1, `und`, or `hi-Latn` / `bn-Latn` / `und-Latn` for South Asian languages typed in Latin letters) and script of the prompt | local detector `backend/lib/promptLanguage.js`: script by Unicode letters, language by distinctive letters and a small stopword model. No model or API call. The prompt text is not copied anywhere |

Whether a build succeeded is `projects.status` (`ready` / `failed`); the build events carry the same language props.
Growth writes onto a person (locale, country, internal flag, the milestones) are made only when the caller proved who they are (a valid access token for that id, or our internal signature). While `GENERATE_AUTH_MODE` is `report`, a request that merely names a user id is not trusted for them; only the project row it creates is tagged.

All of it is deleted with the account (the `users` row, the `projects` rows and the person's `app_events`); `account_deleted` carries none of it.
