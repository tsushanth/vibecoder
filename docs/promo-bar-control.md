# "Built with VibeBuild" bar: creator control

Every published page carries a small bar at the bottom ("Built with VibeBuild", a Report link and a Try Free link). By default it stays.
With the control switched on, the creator of an app can hide it from the publish dialog on the web.

## Switch

`VIBEBUILD_PROMO_BAR_CONTROL` (same name on the API app and on the deploy server). Unset or anything other than `1`, `true`, `on`, `yes`
means off: the bar is on every page, the deploy server does no extra lookup, `POST /api/deploy/:projectId/promo-bar` answers 404 and
`GET /api/deploy/:projectId/deploy` returns exactly the fields it returned before.

## What is stored

`deployments.hide_promo_bar boolean not null default false`, one value per deployment row (migration
`backend/supabase/migrations/20261129000000_deployments_hide_promo_bar.sql`, rollback in `backend/supabase/rollback/`). The migration also
enables row level security on `deployments` and revokes anon/authenticated access (service role only, like the other server-side tables), and
carries the SQL to verify that afterwards. A redeploy under the same name keeps the value. Unpublishing keeps the old row (status `deleted`);
republishing under a new name creates a new row with the default (shown), so the creator sets the choice again. The API always uses the active
row of the project (else the newest).

Apply the migration before turning the switch on. If the column is missing, the deploy server shows the bar, the API still reports apps as
published and offers no control (`promoBarControl: false`), and the setting route answers 503.

## Behaviour with the switch on

- Hidden is `hide_promo_bar = true`. Nothing stored, a lookup error, a lookup slower than 400 ms, or a preview page all show the bar.
  A failed lookup is retried after 5 seconds; simultaneous first views of an app share one query.
- Hidden pages carry no branding, no Try Free link and no extra body padding. A small Report link stays, because every public page that
  hosts user-made content keeps a takedown route.
- Allowed on a vibebuild.cc subdomain and on a verified custom domain (the deploy server only serves domains whose verification is active).
- The deploy server caches the value for 60 seconds per app, so a change shows within about a minute.
- The link target of the bar when it is shown (the landing page with utm tags) is unchanged.

## API

`POST /api/deploy/:projectId/promo-bar` with `{ "userId": "...", "hidden": true | false }`. Same auth as the other deploy routes: the
project's creator, with a verified token for that exact user id (anonymous device ids need a token here too, unlike publish, because the
setting also removes the branded takedown route). 409 if the app is not published; 503 if the migration is missing.

## Turning it on

1. Apply the migration and run the verification queries in it.
2. Deploy the deploy server, API and web with the switch off; check a published page and `GET /api/deploy/:id/deploy` are unchanged.
3. Switch on the deploy server first (it changes nothing while every stored value is false), then the API (the toggle appears).
Rollback is the reverse: API off, deploy server off, then optionally the down migration.
