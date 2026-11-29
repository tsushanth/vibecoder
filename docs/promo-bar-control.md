# "Built with VibeBuild" bar: creator control

Every published page carries a small bar at the bottom ("Built with VibeBuild", a Report link and a Try Free link). By default it stays.
With the control switched on, the creator of an app can hide it from the publish dialog on the web.

## Switch

`VIBEBUILD_PROMO_BAR_CONTROL` (same name on the API app and on the deploy server). Unset or anything other than `1`, `true`, `on`, `yes`
means off: the bar is on every page, the deploy server does no extra lookup, `POST /api/deploy/:projectId/promo-bar` answers 404 and
`GET /api/deploy/:projectId/deploy` returns exactly the fields it returned before.

## What is stored

`deployments.hide_promo_bar boolean not null default false`, one value per published project (migration
`backend/supabase/migrations/20261129000000_deployments_hide_promo_bar.sql`, rollback in `backend/supabase/rollback/`). A redeploy does not
touch it; unpublishing keeps the row, so the choice survives a republish.

Apply the migration before turning the switch on. If the column is missing the deploy server cannot read the setting and shows the bar.

## Behaviour with the switch on

- Hidden is `hide_promo_bar = true`. Nothing stored, a lookup error, or a preview page all show the bar.
- Hidden pages carry no branding, no Try Free link and no extra body padding. A small Report link stays, because every public page that
  hosts user-made content keeps a takedown route.
- Allowed on a vibebuild.cc subdomain and on a verified custom domain (the deploy server only serves domains whose verification is active).
- The deploy server caches the value for 60 seconds per app, so a change shows within about a minute.
- The link target of the bar when it is shown (the landing page with utm tags) is unchanged.

## API

`POST /api/deploy/:projectId/promo-bar` with `{ "userId": "...", "hidden": true | false }`. Same auth as the other deploy routes: the
project's creator, with their own token for a real account. 409 if the app is not published yet.
