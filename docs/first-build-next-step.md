# First build to publish to tweak: the next-step card, the reminder, and how to read the effect

Goal: every new person's first finished build is pushed through two steps, publish it (one tap to a shareable link), then change it once (tweak). Evidence and funnel numbers are below; the events and queries at the end read the 7-day effect.

## Funnel before the change (read 2026-12-01, Replitor project, test and owner accounts excluded)

New accounts with a `users` row since 2026-11-03: 69.

| Step | People | Share of previous step |
|---|---|---|
| Signed up | 69 | |
| Started a build (`build_started`) | 51 | 74% (18 never built) |
| First build ready (`build_ready`) | 51 | 100% (the worker is not where people drop) |
| Published (`publish`, ever) | 25 | 49% of builders |
| Tweaked (`tweak_started`, ever) | 27 | 53% of builders |
| Published and tweaked | 15 | 29% of builders |
| Published within 30 minutes of the first ready build | 21 | 41% of builders (so people who publish do it at once; the rest never do) |
| Tweaked within 30 minutes | 23 | 45% |

By platform (first build source): Android 37 builders, 20 published, 20 tweaked; web 14 builders, 5 published, 7 tweaked. Since 11-17 Android is 28 of 38 builders.

Where first-build users drop: after the first ready build, 14 of 51 did neither (built only), 10 only published, 12 only tweaked. There is no second chance in the product: 5 of the 69 accounts (4 of 51 builders) have a push token, and none has reported notifications allowed yet (the field arrives with the app release after 2.7.5), so a push reaches almost nobody today. Publishing on Android asked for a typed sub-domain (3 or more characters) in a dialog; that is the one step in the path that needs typing and thinking.

Return, by what a builder did (people whose first day plus 1 or plus 7 has passed; "back" counts any event on a later day, including a tweak or a publish, so it flatters the tweakers):

| Group | People | Back next day | Back days 2 to 8 | Back day 7 or later |
|---|---|---|---|---|
| Signed up, never built | 18 | 1 | 0 of 16 | 0 |
| Built only | 14 | 0 of 13 | 3 of 9 | 0 of 9 |
| Built and published | 10 | 2 of 10 | 1 of 8 | 0 of 8 |
| Built and tweaked | 12 | 3 of 12 | 2 of 9 | 1 of 9 |
| Built, published and tweaked | 15 | 9 of 14 | 5 of 10 | 2 of 10 |

Caution (read this before quoting "builders return 40% vs 10%"): that figure counts a tweak or publish on a later day as a return, and the groups are self-selected (the people who do more on day 1 are the people who come back). With the stricter definition (a visit, `app_open` or `login`, on days 1 to 7 after the first build day, never counting a publish or a tweak) and 36 builders whose week has passed, the groups are indistinguishable: 4 of 10 for "neither", 2 of 7 "published only", 4 of 9 "tweaked only", 3 of 10 "both". `app_open` only exists from 2026-11-26 for Android, so those early cohorts also under-count Android returns. The causal claim (publishing and tweaking make people return) is not established by this data; the change below is the cheapest test of it, and the queries at the end are built so that the answer is not circular.

## What changed

Server (`backend/`, Fly `vibecoder-api`):
- New events, all in the allow-list of `lib/appEvents.js` (no free text can be stored): `first_build_completed`, `publish_prompt_shown`, `publish_prompt_tapped`, `tweak_prompt_shown`, `tweak_prompt_tapped`, `tweak_submitted`. New props `via` (`next_step`, `reminder`, `suggestion`, `typed`, `manual`), `category` (`games`, `tools`, `sites`, `trackers`), `slot` (0 to 9). No migration: `app_events` has no constraint on event names.
- `first_build_completed`: written by the server next to the person's first `build_ready` (`lib/buildEvents.js`).
- `POST /api/events/next-step` (signed in, 30 a minute): `{ action: publish_shown | publish_tapped | tweak_shown | tweak_tapped, via?, category?, slot? }`.
- `tweak_submitted` is written next to `tweak_started` with `via` (`suggestion` when the app says the text was a suggested one, else `typed`). The existing `publish` event now carries `via` when the app sends it. "published" in the measurement list is the existing `publish` event.
- One reminder push the day after the first ready build (`lib/tweakReminder.js`, sweep every 15 minutes, `TWEAK_REMINDER_MODE=off` turns it off): Android only, data only (the app builds the notice in the person's language), existing FCM path, no email, no iPhone. Sent only when: first ready build 23 to 47 hours ago, no tweak since, no earlier reminder (one per person ever, `push_result` with `push_kind=tweak_reminder`), and the app reported notifications allowed (latest `push_token_registered` has `notifications_enabled=true`; a person who turned notifications off, or an older app that does not report it, is never sent one). At most 25 a sweep.

Android (app 2.7.6): see the release notes in `docs/DEPLOYED.md`.

## Events and what they mean

| Event | Written by | Props | Meaning |
|---|---|---|---|
| `first_build_completed` | server | `build_kind`, `source` | the person's first ready build |
| `publish_prompt_shown` | app | `via`, `category`, `source` | the Publish it step was on screen (once per finished build) |
| `publish_prompt_tapped` | app | `via`, `source` | the person tapped Publish it |
| `publish` | server | `source`, `via` | the app was published (`via=next_step` when it came from the card) |
| `tweak_prompt_shown` | app | `via`, `category`, `source` | the three suggested tweaks were on screen |
| `tweak_prompt_tapped` | app | `via`, `category`, `slot`, `source` | one suggestion was tapped (it fills the change box; nothing is sent yet) |
| `tweak_submitted` | server | `via` (`suggestion`/`typed`), `source` | a change request was accepted (same moment as `tweak_started`) |
| `push_result` with `push_kind=tweak_reminder` | server | `push_outcome` | the reminder was sent (or not: `sent`, `failed`, `no_token`, ...) |
| `push_opened` with `push_kind=tweak_reminder` | app | | the reminder was tapped |

## Queries (Replitor project, SELECT only; exclude test accounts with the pattern used in `docs/analytics.md`)

Funnel for first builds from the day the release reaches people (set `:from`), by whether the card was used:

```sql
with cohort as (
  select e.user_id, e.created_at as t0
  from app_events e
  where e.event = 'first_build_completed' and e.created_at >= date '2026-12-03'   -- :from
    and not exists (select 1 from auth.users a where a.id::text = e.user_id and a.email ~* '(sushanth|puzzleverse|kreativekoala|supravoice|sendsmiles|calldesk\.tech|example\.com|vbtest|(^|[^a-z])test([^a-z]|$)|cloudtestlabaccounts)')
)
select count(*) as first_builds,
  count(*) filter (where exists (select 1 from app_events x where x.user_id=c.user_id and x.event='publish_prompt_shown' and x.created_at >= c.t0)) as saw_publish_prompt,
  count(*) filter (where exists (select 1 from app_events x where x.user_id=c.user_id and x.event='publish_prompt_tapped' and x.created_at >= c.t0)) as tapped_publish_prompt,
  count(*) filter (where exists (select 1 from app_events x where x.user_id=c.user_id and x.event='publish' and x.created_at between c.t0 and c.t0 + interval '24 hours')) as published_24h,
  count(*) filter (where exists (select 1 from app_events x where x.user_id=c.user_id and x.event='tweak_prompt_shown' and x.created_at >= c.t0)) as saw_tweak_prompt,
  count(*) filter (where exists (select 1 from app_events x where x.user_id=c.user_id and x.event='tweak_prompt_tapped' and x.created_at >= c.t0)) as tapped_tweak_prompt,
  count(*) filter (where exists (select 1 from app_events x where x.user_id=c.user_id and x.event='tweak_submitted' and x.created_at between c.t0 and c.t0 + interval '24 hours')) as tweaked_24h,
  count(*) filter (where exists (select 1 from app_events x where x.user_id=c.user_id and x.event='tweak_submitted' and x.props->>'via'='suggestion' and x.created_at between c.t0 and c.t0 + interval '24 hours')) as tweaked_from_suggestion_24h
from cohort c;
```

Day-7 return for people who published or tweaked within 24 hours of the first build versus people who did not. A return is a visit (`app_open` or `login`) on a later UTC day, never a publish or a tweak (otherwise the groups are compared by the thing that defines them). Only people whose window has closed are counted. `d1` is the exact next day, `d1_7` is any day 1 to 7 after the first build day, `d7` is exactly day 7 (rows with `d7_elig` under 20 are not readable).

```sql
with cohort as (
  select e.user_id, min(e.created_at) as t0
  from app_events e
  where e.event = 'first_build_completed' and e.created_at >= date '2026-12-03'   -- :from; before the release use event = 'build_ready' and group by user (first row)
    and not exists (select 1 from auth.users a where a.id::text = e.user_id and a.email ~* '(sushanth|puzzleverse|kreativekoala|supravoice|sendsmiles|calldesk\.tech|example\.com|vbtest|(^|[^a-z])test([^a-z]|$)|cloudtestlabaccounts)')
  group by 1
), f as (
  select c.user_id, (c.t0 at time zone 'utc')::date as d0,
    exists (select 1 from app_events x where x.user_id=c.user_id and x.event='publish' and x.created_at between c.t0 and c.t0 + interval '24 hours') as pub,
    exists (select 1 from app_events x where x.user_id=c.user_id and x.event in ('tweak_started','tweak_submitted') and x.created_at between c.t0 and c.t0 + interval '24 hours') as tw
  from cohort c
), seen as (select distinct user_id, (created_at at time zone 'utc')::date as dy from app_events where event in ('app_open','login'))
select case when pub and tw then '3 published+tweaked' when pub then '2 published only' when tw then '1 tweaked only' else '0 neither' end as grp,
  count(*) as n,
  count(*) filter (where d0 + 1 < current_date) as d1_elig,
  count(*) filter (where d0 + 1 < current_date and exists (select 1 from seen s where s.user_id=f.user_id and s.dy = f.d0 + 1)) as d1_back,
  count(*) filter (where d0 + 7 < current_date) as d7_elig,
  count(*) filter (where d0 + 7 < current_date and exists (select 1 from seen s where s.user_id=f.user_id and s.dy between f.d0 + 1 and f.d0 + 7)) as d1_7_back,
  count(*) filter (where d0 + 7 < current_date and exists (select 1 from seen s where s.user_id=f.user_id and s.dy = f.d0 + 7)) as d7_back
from f group by 1 order by 1;
```

The honest effect is before and after, not group against group (the groups are self-selected): compare the share who published within 24 hours and the share who tweaked within 24 hours for first builds before and after the release date, over the same funnel query (`docs/analytics.md` query 0 and the first query above). Stop rule from the usage report: if the publish share has not moved above 38% after 40 new accounts, revert the card and keep the banner.

The reminder, per person (does it bring tweaks that would not have happened):

```sql
select r.user_id, r.created_at as reminded_at,
  exists (select 1 from app_events o where o.user_id=r.user_id and o.event='push_opened' and o.props->>'push_kind'='tweak_reminder' and o.created_at > r.created_at) as opened,
  exists (select 1 from app_events t where t.user_id=r.user_id and t.event='tweak_submitted' and t.created_at between r.created_at and r.created_at + interval '48 hours') as tweaked_within_48h
from app_events r
where r.event='push_result' and r.props->>'push_kind'='tweak_reminder' and r.props->>'push_outcome'='sent'
order by r.created_at desc;
```

Honest limit: the reminder reaches only people with a token and notifications allowed, which is a handful today. The in-app reminder (next launch, 20 hours or more after the first build, no tweak yet) reaches everyone; its events are `tweak_prompt_shown` / `tweak_prompt_tapped` with `via=reminder`.
