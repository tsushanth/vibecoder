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
| `build_ready` | the worker returned a finished build | `duration_ms` (start to ready), `source`, `build_kind` |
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

## Return loop events

Added so that returns, shares and visits can be measured per project. All are `app_events` rows; every prop passes the same closed validators as above (`backend/lib/appEvents.js`), so none carries free text. A failure to record any of them never affects a build, a request or a page.

| event | written when | props |
|---|---|---|
| `build_started`, `build_ready`, `build_failed`, `tweak_started`, `tweak_ready`, `tweak_failed`, `unpublish` | as before | now also `project_id` |
| `publish` | as before | `project_id`, `republish` (the app was already live), `age_bucket` (`same_day`, `d1_3`, `d4plus`: the app's age when published) |
| `project_opened` | the web app opened one of the person's own apps (once per tab session; recorded only for the caller's own project) | `project_id`, `surface` (`project_page`, or `email` after a tracked link), `source` |
| `share_clicked` | a share action on a published app | `project_id`, `method` (`link`, `qr`, `system`, `whatsapp`), `surface`, `source` |
| `link_copied` | the live address was copied | `surface`, `source` (no project id) |
| `visitor_kit_shown` | the first-visitor kit was on screen (web, flag off by default) | `project_id`, `visits_bucket` (`zero`, `1_9`, `10plus`) |
| `door_shown`, `door_clicked` | a button for a feature that is not built was shown / tapped. The events and `POST /api/events/client` exist; no such button is built yet. | `door` (`domain`, `play_listing`, `database_login`, `payments`, `whatsapp_notify`, `client_folder`, `apk_export`), `surface` |
| `apk_export_started`, `apk_export_ready`, `apk_export_failed` | the server asked the worker for an Android export, and how it ended | `source`, `status` / `error_code` on failure (no project id) |
| `custom_domain_add_clicked` | the web publish dialog's "add domain" action | `surface`, `source` (no project id) |
| `custom_domain_verified` | a custom domain changed to active (once) | none |
| `app_visit` | a person loaded a published app, or the creator's own browser did (written by the deploy server, off unless `VISIT_EVENTS_ENABLED=true`) | `project_id`, `is_owner`, `referrer_kind` (`none`, `self`, `search`, `social`, `messaging`, `other`; the host of the referrer mapped to one word, nothing else kept), `source`. An owner row carries the creator's user id; a visitor row has none. One row per counted visit, one per 30 minutes for the creator's browser. Messaging apps usually send no referrer, so they mostly read as `none`. |
| `app_open` | as before | now also `returned_via` when the request carried `x-vb-via: <campaign>` (the web app sends it for 30 minutes after a tracked link) |
| `tracked_link_clicked`, `return_mail_sent`, `return_mail_unsubscribed`, `return_mail_suppressed` | see `docs/return-mail.md` | `campaign`, `channel`, `mail_reason` |

Client actions arrive at `POST /api/events/client`: signed in only, a closed event list, and each event keeps only the props listed for it. 120 a minute per address (checked before the sign-in lookup) and 60 a minute per person, a 4 KB body limit, and their own small pool of database writes so they cannot crowd out build events. An event that names a project is recorded only when that project belongs to the signed-in person. Turn the web emission off with `NEXT_PUBLIC_CLIENT_EVENTS=0`.

### Which events carry `project_id`, and why

Decided one by one. A project id is kept only where a per-project question needs it; everything else counts people or actions.

| event | `project_id` | why |
|---|---|---|
| `build_started`, `build_ready`, `build_failed` | yes | tie a build's outcome and duration to the app (before this, outcomes were matched by order per person and could swap) and to a later return of that app |
| `tweak_started`, `tweak_ready`, `tweak_failed` | yes | the edit-versus-rebuild question needs to know whether a change went to an app the person had before |
| `publish` | yes | with `republish` and `age_bucket`, separates a first publish from an update, and links to the app's later visits |
| `unpublish` | yes | pairs with the publish of the same app (how long it stayed live) |
| `app_visit` | yes | the visits an app gets, split into the creator's own and others |
| `project_opened`, `share_clicked`, `visitor_kit_shown` | yes, only for the caller's own project | the per-app share and return funnel |
| `apk_export_*` | no | the question is how many people export, not which app; the person id is enough |
| `link_copied`, `custom_domain_add_clicked`, `door_*`, `return_mail_*`, `tracked_link_clicked` | no | counts of people and actions |

### What is now linkable, in plain language

Project ids were not on usage events before. With the events above on, a person's events can be joined to their projects (and through them to the app's title, prompt and address, which already live in `projects`). That makes these things answerable for a named account:

- when each of their apps was built, changed, published and unpublished, and whether a publish was an update of an app that was already live;
- when they opened an app, shared it and by which route (copy, system share, WhatsApp), and whether they exported it for Android;
- which of their apps got visits from other people, and from what kind of place (search, social, a messaging app, none), once `app_visit` is on. Visitor rows carry no user id; rows for the creator's own browser carry the creator's id;
- which update email (campaign) brought them back, once update emails exist (`returned_via`, `tracked_link_clicked`).

Not linkable: the text of any prompt or change request, an email address, an IP address, the address a visitor came from (only a one-word class), anything a visitor typed. Account deletion removes the person's own rows by user id; visitor rows have no user id and stay, keyed to a project id that no longer exists. The privacy page has not been changed: it should be reviewed against this list before the events are deployed.

Not instrumented yet (needs other work): `primitive_used` per generated app (needs the app platform to report), an `is_internal` flag on users (needs a column and a backfill), `error_reason` on every failed build, and the Android emit points (`project_opened` from the home list, `share_clicked`, `door_*`, `apk_export` taps).

```sql
-- share and visit funnel per published app, last 30 days (the predicate `props ? 'project_id'` lets the optional index be used)
select e.props->>'project_id' as project_id,
       count(*) filter (where e.event = 'publish') as publishes,
       count(*) filter (where e.event = 'share_clicked') as shares,
       count(*) filter (where e.event = 'app_visit' and e.props->>'is_owner' = 'false') as visitor_visits,
       count(*) filter (where e.event = 'app_visit' and e.props->>'is_owner' = 'true') as owner_visits
from app_events e
where e.props ? 'project_id' and e.created_at > now() - interval '30 days'
group by 1 order by visitor_visits desc limit 50;

-- one project's events (uses the index app_events_project_id)
select event, created_at, props from app_events where props ? 'project_id' and props->>'project_id' = '<project id>' order by created_at;
```

`source` is `web`, `android`, `ios` or `api` (anything else). It comes from the request's user agent or `X-Client-Platform` header.

What is never stored: prompt text, tweak text, email addresses, error messages, project titles or addresses, IP addresses. Project ids are stored as the `project_id` prop (a uuid) on the events listed under "Return loop events", so an edit, a publish or a return can be tied to one project. The allow-list is
enforced in `backend/lib/appEvents.js` (an unknown event is dropped; every prop passes a per-key validator, so free text cannot be
stored even if a caller passes it). When an account is deleted its events are deleted too (best effort), and the `account_deleted`
row that remains carries no user id.

Limits to keep in mind when reading numbers:

- Events exist only from the day the migration and the API release went live. Cohorts from before that day have no history; the retention queries start at the first event.
- Writes are fire and forget with a 2 second timeout and a cap on pending inserts. Under a database outage events are dropped, not retried, so counts are a slight under-estimate.
- `build_started` has no project id, so a build's outcome is matched to a start by order per person (see query 2), not by id. Two builds running at once for one person can swap outcomes.
- Test and owner accounts are excluded in the queries by an email pattern, as in the retention report. Adjust the pattern if you add more.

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
thumbnails, views inside the VibeBuild app and the creator's own browser (after opening the app from VibeBuild; the browser carries a cookie for a year. While `VISIT_EVENTS_ENABLED` is off it is the old plain cookie; with it on it is signed, so a creator's own visit can be told from anyone else's. The old plain cookie keeps a browser out of the count but is never used to tell a creator's visit from anyone else's) are left out,
and the same browser counts once per 30 minutes. A creator on another device, or who types the address without ever opening
the app from VibeBuild, is counted. No visitor data is stored. `projects.play_count` is unrelated and still mixes all of these.

```sql
select v.day, count(*) as apps_visited, sum(v.visits) as visits, count(distinct p.creator_id) as creators
from vibebuild_app_visits v join projects p on p.id = v.project_id
group by 1 order by 1 desc limit 30;
```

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
