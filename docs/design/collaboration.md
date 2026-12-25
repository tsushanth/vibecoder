# Project collaboration: the smallest safe model

Status: spike, behind `PROJECT_COLLAB=on` (default off), migration proposed and not applied, no web UI. Nothing here changes behaviour while the flag is off.

## Goal and non-goals

Let a project's owner give other signed-in people access to the same project, with a short list of things each role may do, and a record of who did what. Not goals for this step: organisations or workspaces, billing per seat, real-time co-editing, comments, ownership transfer, a web UI.

Demand for this is unproven, so the design picks the smallest thing that is safe to leave switched on for a handful of people, and keeps the permission table as data so it can be loosened or tightened without touching routes.

## Model

Ownership is not a row. The owner of a project is always `projects.creator_id`. The new table holds only editors and viewers, so there is no row that can be forged, edited or deleted to take, move or remove ownership, and no "last owner" case. (`owner` exists as a role in the permission table and in `GET .../members/me`, but never as a stored value. Transfer of ownership is a separate, later operation.)

`vibebuild_project_members` (new, prefixed because the database is shared; see `backend/supabase/migrations/20261129000000_project_collaboration.sql`):

| column | meaning |
|---|---|
| `project_id` | the project; cascade delete |
| `user_id` | null until the invitation is accepted; a real account id |
| `invited_email` | lower-cased address the invitation was sent to |
| `role` | `editor` or `viewer` (check constraint: never `owner`) |
| `status` | `pending`, `active`, `revoked`, `removed` |
| `invited_by` | the owner who invited |
| `token_hash`, `expires_at` | sha256 of the invitation nonce, expiry; cleared on accept and revoke |
| `accepted_at`, `created_at` | timestamps |

Unique indexes: one pending invitation per (project, address); one active seat per (project, user) and per (project, address). These also settle races (two accepts, two invites). Rows are kept after revoke or removal: the daily invitation caps count them, so revoke-and-resend is not a way around a cap.

`vibebuild_project_member_events` (append-only audit trail, no foreign keys so it outlives a deleted project): `project_id, actor_id, event, subject, detail, created_at`. Events: `invited, revoked, accepted, role_changed, removed, left, member_action`. It never stores an email address (a short digest) or a token.

Both tables have row level security on and no access for anon or authenticated: only the API's service role reads or writes them.

## Who may do what

Permissions are data (`ROLE_ACTIONS` in `backend/lib/collab.js`). An action not in the table is denied for everyone.

| action | route | owner | editor | viewer | wired in this spike |
|---|---|---|---|---|---|
| tweak | `POST /api/projects/:id/tweak` | yes | yes | no | yes |
| retry a failed build | `POST /:id/retry` | yes | yes | no | yes |
| revert to a version | `POST /:id/revert/:sha` | yes | yes | no | yes |
| rename | `PATCH /:id` (title only) | yes | yes | no | yes |
| export apk | `POST /:id/export-apk` | yes | yes | no | yes |
| visibility (public or not) | `PATCH /:id` (`isPublic`, alone or with a title) | yes | no | no | yes |
| fork | `POST /:id/fork` | n/a (own project) | yes | yes | no change needed: fork has no creator check |
| read a private project | project reads | yes | yes | yes | no: reads are not role-gated in this spike |
| publish, unpublish | deploy routes | yes | no | no | no (stay creator-only) |
| delete | `DELETE /:id` | yes | no | no | no (stays creator-only) |
| export source to GitHub | github export | yes | no | no | no (stays creator-only) |
| custom domains, secrets, schema | domains and secrets routes | yes | no | no | no (stay creator-only) |
| manage members | the new `/members` routes | yes | no | no | yes (own router) |

Things to know about this table:

- `tweak` and `revert` redeploy the new bundle to the project's live address when the project is published. So an editor can change a live site, even though first publish, unpublish and domains are owner-only. This is deliberate for the spike (an editor who cannot ship a fix is not much use) and recorded as an open question below. Every such action by a non-owner is written to the audit trail before it is allowed.
- A request is checked against the verified account behind the request, not against the `userId` in the body. Actions cost the actor's own quota, as they do today.
- A viewer has no write rights. Because project reads are not role-gated today, the viewer role only adds "shared with me" listing until private reads exist.

Wiring: each route keeps its original line and adds one condition, so the owner path and the flag-off path are unchanged:

```js
if (project.creator_id !== userId && !(await collabAllows(req, project, userId, 'tweak'))) return res.status(403)...
```

`collabAllows` returns the plain value `false` at once when the flag is off. When it is on it requires a valid token for exactly that id, then calls `canActOn(project, user, action)`, then writes the audit row, and only then returns true. Any error, unknown action, unknown role or missing token returns false (the existing 403).

## Anonymous device ids

Collaborators must have verified accounts. Concretely:

- Inviting, accepting, listing and removing use only the verified access token (like the secrets routes). A device id that has no account cannot own an invitation flow: it has no token, so it gets 401.
- Accepting requires a token whose email is confirmed and equal (case-insensitively) to the address that was invited. A forwarded link does not work for anyone else.
- For member access on the project routes the existing "anonymous ids need no token" exemption does not apply: `canActOn` is only given `verified: true` when the request's own token proves that exact id.
- The existing open gap (an unproven anonymous id can act as that id) is unchanged for owners and is not widened: a member row can never be matched by an unproven id.

## Invitations

1. Owner calls `POST /api/projects/:id/members/invitations` with `{email, role}`. The server creates a `pending` row, signs a token, and hands the link to the email sender. The link is never returned in the response.
2. Token: `v1.<invitation id>.<project id>.<expiry>.<nonce>.<hmac>`, HMAC-SHA256 under `COLLAB_INVITE_KEY` (32+ characters, no other key is ever used, nothing is signed or accepted without it). The row stores only sha256 of the nonce. Seven days by default.
3. The email link is `https://<web app>/invite#<token>`. The token is in the fragment, so it is not sent to any server, logged, or leaked in a Referer header by the page that opens it.
4. The page shows the project and the role and has one confirm button, which sends `POST /api/projects/:id/members/accept {token}` with the signed-in user's token. A GET never changes state, so mail scanners and link previews cannot accept an invitation. ("One click" is one click on the confirm page.)
5. Accept checks, in order: signature and expiry, that the token's project is the project in the URL, the row exists and is `pending`, the nonce hash matches (constant time), the account's confirmed email equals the invited address, the caller is not the owner, a free seat. Then one guarded update (`pending` to `active` where still `pending`) makes the member; losing a race with a revoke or a second accept matches no row. Every malformed, forged, expired, replaced, revoked or wrong-project token gets the same 404.
6. The owner can cancel a pending invitation (`DELETE .../members/invitations/:invitationId`), change a role (`PATCH .../members/:memberId`, editor or viewer only), or remove a member (`DELETE .../members/:memberId`). A member may remove themself (leave). Nothing removes the owner because the owner has no row.

The email sender is injected. In this spike it is a stub that sends nothing (the invitation stays pending and the response says `emailSent: false`); wiring it to the real sender is the first step after review.

## Limits (data, not code paths)

`DEFAULT_LIMITS` in `backend/lib/collab.js`, overridable with `PROJECT_COLLAB_LIMITS` (JSON) and clamped to hard maxima: 5 seats per project (active plus pending), 10 pending invitations, 20 invitations per owner per day, 3 invitations per address per day across all projects, 7 day expiry. Setting seats to 0 closes the feature. A per-plan seat table is a one-line extension; no pricing is implied.

## Threat model

| Threat | Mitigation | Test |
|---|---|---|
| Cross-project access (IDOR): use a membership, an invitation id or a member id from project A against project B | Every lookup and every write is scoped by project id AND row id or user id; an id from another project matches nothing and answers 404. A membership grants nothing outside its project | `canActOn` isolation; revoke, role change and `me` IDOR tests |
| Existence oracle: probing which projects exist | Strangers and missing projects get the same 404; members get 403 only on owner-only routes | route tests |
| Invitation link guessing or tampering | 128-bit nonce, HMAC over every field, hash-only storage, constant-time compares, 7 day expiry, one generic 404 for every failure, per-IP request rate limit | token and accept tests (forged, swapped, truncated, other key, wrong project, expired) |
| Forwarded or leaked link | Accept requires a confirmed email equal to the invited address; the link is in the URL fragment; a failed attempt by someone else does not burn it | accept tests |
| Role escalation | Role comes only from the row; invitations and role changes accept `editor` or `viewer` only; only the project's creator may manage members; extra body fields (`status`, `user_id`, `project_id`, `token_hash`) are ignored; a stray `owner` row grants nothing | escalation and mass-assignment tests |
| Removal or takeover of the owner | Owner is `creator_id`, not a row; there is nothing to remove or promote; no route writes `creator_id` | ownership tests |
| A collaborator deleting or publishing | Delete, first publish, unpublish, domains, secrets, source export and visibility are owner-only and are not wired to the member check; a static test lists the only call sites of the member check | wiring tests |
| A collaborator changing a live site | Allowed for editors through tweak and revert (see above); audited before it is allowed; the owner can revert or remove the editor | wiring tests; open question |
| Anonymous or unproven id acting as a member | Member rights need a valid token for that exact id | wiring tests |
| Notification spam (to third parties) | Per-project pending cap, per-owner daily cap, per-address daily cap across all owners, one live invitation per address per project, revoked rows still count, the mail is a fixed template (the sender must escape the one owner-chosen field, the project title) | invitation limit tests |
| Concurrent accept, revoke, invite | Unique partial indexes plus guarded updates | race test |
| Lost audit | A non-owner action is refused if its audit row cannot be written | `collabAllows` test |
| Fail-open on outage | Any database error, missing key, missing token or unknown input is a refusal (503 on the collaboration routes, 403 on project routes) | outage tests |

## Rollout

1. Review this PR. The flag is off, so merging changes nothing in behaviour.
2. Apply the migration by hand in the database the API uses. Set `COLLAB_INVITE_KEY` as a secret. Wire the invitation email sender.
3. Turn `PROJECT_COLLAB=on` for a trial. With the flag on and the tables missing every collaboration route answers 503 and non-owners are refused, so it fails closed. Rollback: unset the flag; the down migration drops the tables.

## Known gaps and open questions

- Editors can change a live site through tweak and revert. Decide: accept (as in this spike), or require the owner to approve, or add a per-project "editors may change the live site" setting.
- Project reads (`GET /:id`, files, versions) are not role-gated, so the viewer role does not yet restrict reading anything. Private projects need a read gate before viewer means more than "listed for me".
- Account deletion of an owner deletes the project and every membership with it; a collaborator's work on that project is lost with it. Ownership transfer would be the answer and is not built.
- The invitation address and the account address must match. A person invited at a work address who signs in with another needs a new invitation to the right one. Intended, but worth watching.
- No resend, no decline-and-block, no suppression list for people who do not want invitations. The per-address cap limits harm but a recipient cannot opt out.
- Audit trail has no read route or retention rule yet.
- Fork: a collaborator can fork a project they can see, as anyone can today.
- Coins, usage and quotas are charged to the acting person, not the owner. Whether the owner should fund collaborators is a pricing decision, not made here.
- Only the five project routes above, plus the member routes, know about members. Everything else (publish, domains, secrets, GitHub, schema) is untouched and creator-only.
- Web UI: none. The settings screen needs a members list, an invite form, the confirm page at `/invite`, and a "shared with me" list (`GET /api/projects/shared-with-me` exists).

## Tests

`backend/test/unit/collab.test.mjs` (permission table, limits, token, `canActOn`, `collabAllows`), `backend/test/integration/collaboration.test.mjs` (every member route against an in-memory database that enforces the same unique indexes), `backend/test/integration/collab-wiring.test.mjs` (the real project routes with the flag off and on, per route and per role), `backend/test/integration/collab-mount.test.mjs` (the real `server.js`, flag off and on). The platform's cross-tenant gate suite targets the generated-app proxy and a scratch Postgres; it does not cover these routes, so the same attack shapes (other project's ids, forged credentials, both directions) are repeated here against the backend routes.
