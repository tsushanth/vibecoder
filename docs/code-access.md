# Code access: code view, ZIP download, GitHub export, import

Everything here is behind switches that default to OFF. With all of them off, the API and the web app behave exactly as before.

## Switches

| Switch (API, Fly secret / env) | Web (build-time) | Turns on |
|---|---|---|
| `CODE_VIEW_ENABLED=1` | `NEXT_PUBLIC_CODE_VIEW=1` | Read-only code view and ZIP download on the project page |
| `GITHUB_EXPORT_UI_ENABLED=1` | `NEXT_PUBLIC_GITHUB_EXPORT_UI=1` | "Send to GitHub" panel (inside the code section). Also makes `POST /api/github/export` require the caller's own sign-in token |
| `PROJECT_IMPORT_ENABLED=1` | `NEXT_PUBLIC_PROJECT_IMPORT=1` | "Import a project" (ZIP or pasted HTML) on the apps page |

The API is the gate. The web switches only show or hide buttons. When an API switch is off its routes answer as a path that does not exist, and no rate limiter or cost counter is touched.

The worker needs the new `GET /bundle-at/:repoName/:sha` route (this PR) before downloading or viewing an earlier version works. Without it, the current version still works and an earlier version answers "not available right now".

## Routes

| Route | Who | Notes |
|---|---|---|
| `GET /api/projects/:id/code[?sha=]` | creator, or anyone for a project the creator listed publicly (the current files only; `?sha=` is creator only) | File list plus text contents as JSON. Text files over 512 KB, or beyond 3 MB in one answer, are listed without content. `skipped` / `skippedCount` name stored files whose names the view and the ZIP cannot carry |
| `GET /api/projects/:id/download[?sha=]` | same | The files re-packed as a ZIP (`attachment`, `nosniff`). `X-Omitted-Files` says how many files were left out |
| `POST /api/projects/import` | the signed-in account named in `creatorId` | See Import |
| `GET /api/github/status` | anyone, only with the export switch | `{ tokenExport: true, oauth: { configured: false } }` |
| `POST /api/github/export` | the project's creator | Already existed. Needs the creator's token when the export switch is on |

Read access follows the existing visibility rule: a private project answers 401 without a valid token and 404 to a signed-in stranger; a listed (public) project can be read by anyone, which matches that it can already be remixed. Earlier versions are not part of what a listed project shares (remixing copies the current files only), so `?sha=` is for the creator and answers 403 `owner_only` to everyone else. Platform files (`vibe.manifest.json`, `vibe.schema.json`, `vibe.jobs.json`, the same rule as the publish step) are shown only to the creator. Identity is only ever the verified access token, never an id in the request.

Cost and limits for the code view and download: the current files go through the shared bundle cache (keyed by repo and `updated_at`, 60 s); a saved version is cached by (repo, commit) for 10 minutes (a commit never changes); one worker fetch per key at a time; at most 2 reads at once per API process (the rest answer 503 `busy` with `Retry-After`); 30 requests a minute per address and per signed-in person. The worker reads bundles without blocking its process (git runs asynchronously with argument lists, at most 2 at once, a short queue, then 503 `busy`) and removes links before zipping.

Known and unchanged by this work (listed for a separate decision): `GET /api/projects/:id`, `GET /api/projects/:id/files`, `POST /api/projects/:id/fork` and `GET /api/projects/:id/versions` return or copy the stored bundle for any caller who knows the project id, listed or not, so "private" is not binding until those are aligned; and `POST /api/github/export` with the export switch off still trusts the `userId` in the body. The new routes are stricter than all of these.

## Import

`POST /api/projects/import { creatorId, creatorName?, title?, zip?: <base64>, html?: <string> }`, exactly one of `zip` or `html`.

- Limits: ZIP 5 MB; at most 600 entries and 300 kept files; 2 MB per file; 12 MB unpacked; compression ratio 150 for files over 64 KB. Pasted HTML 1 MB.
- Nothing is executed or written to disk on the server. The archive is read in memory, every size is checked before any byte is inflated, and the project is stored from a fresh re-pack that only contains validated paths.
- Refused outright: path traversal, absolute or backslash paths, control characters, duplicate names (also by case), overlapping entries, encrypted entries, ZIP64 or split archives, wrong checksums, zip bombs.
- Skipped and listed: symlinks and special files, dot-files, `__MACOSX`, `node_modules`, source and server files (anything outside the allowlist: html, css, js, json, svg, txt, md, xml, webmanifest, common images and fonts), and files whose bytes do not match their extension (an HTML page named `.png`).
- Site root: the top of the ZIP, the single folder GitHub wraps a download in, or a `dist`, `build`, `out`, `docs` or `public` folder inside either.
- A best-effort check, not a guarantee. The scanner the generator uses on its own output (vendored `scanner.js`, byte-identical, drift-tested) looks for obvious hard-coded keys and obvious calls to other sites (`fetch`, `WebSocket`, `EventSource`, `XMLHttpRequest.open`, outside `<script src>`, private addresses) in html, js, css and svg, and for keys in json, txt, md, xml and webmanifest files. A finding refuses the import and reports kind, file and line only. It does not stop a page from reaching other hosts in ways it does not look for (images, stylesheets, `url()`, `sendBeacon`, dynamic `import()`, built-up strings, iframes, forms, redirects ...), and a key that is split or encoded passes. Published apps have no Content-Security-Policy, so nothing else enforces it. External images and fonts are warnings.
- The check runs in a worker thread with a 3 second limit and at most 2 at a time (a file that takes longer is refused, and the API keeps serving). Its patterns run in linear time and accept exactly what the previous version of the check accepted. Measured on 1 MB adversarial inputs: warm runs take 20 to 95 ms, a cold first call up to about 270 ms; the time limit above is the backstop.
- Platform files are not accepted from a ZIP: `vibe.manifest.json`, `vibe.schema.json`, `vibe.jobs.json`, `vibe.js`, `vibedata.js`, `hooks.js`, `pack.config.js` at the top, and `CLAUDE.md` anywhere. A file and a folder with the same path (`a.html` and `a.html/b.css`) refuse the ZIP. The worker unpacks and checks the bundle before the repo is created, and removes a repo it created if the push fails.
- The project is created private (never listed), owned by the caller, through the same worker call a save uses. The same cost windows as a save apply (per address, per person, daily budget, kill switch), plus 10 imports per hour per address.

What works: static builds. Exports of Lovable, Replit or Bolt projects as GitHub ZIPs work when the ZIP holds a static build (`index.html` at the top or in `dist`/`build`/`out`). What does not: framework source (React, Vite, Next.js before the build step: refused with a specific message), anything that needs a server or a database, sites with an obvious key or an obvious call to another site (the best-effort check refuses them), and ZIPs over 5 MB.

## GitHub export

Exists: the creator pastes a fine-grained token that can write to one repository (Contents: read and write). It is sent once to the API, used for that single request to `api.github.com`, never stored, logged or echoed. The target repository must already exist and have a first commit; VibeBuild never creates repositories. The push is a fast-forward commit (no force).

Not set up: signing in with GitHub, so no token has to be pasted. That needs a GitHub App that only the account owner can register. The panel shows a disabled "Sign in with GitHub" button with a "not set up" note until it exists.

### Config spec for GitHub sign-in (not built)

1. Register a GitHub App (not an OAuth App), so access can be limited to chosen repositories and tokens expire.
   - Callback URL: `https://<api host>/api/github/callback`
   - Permissions: Repository, Contents: read and write; Metadata: read. Nothing else, no webhooks.
   - "Expire user authorization tokens": on. "Request user authorization (OAuth) during installation": on.
   - Install target: the creator's own account, selected repositories.
2. API secrets: `GITHUB_APP_CLIENT_ID`, `GITHUB_APP_CLIENT_SECRET`, `GITHUB_APP_SLUG`, `GITHUB_OAUTH_STATE_SECRET` (random, 32+ characters, signs the `state` value that binds a sign-in to the VibeBuild user).
3. Code still to write: `GET /api/github/connect` (signed `state`, redirect), `GET /api/github/callback` (verify state, exchange the code on the server, keep the user token encrypted or only for the session), export through that token, `oauth.configured: true` in `/api/github/status`. If tokens are kept, a table such as `github_connections(user_id, github_login, token_enc, refresh_token_enc, expires_at)` and a migration are needed (none is included here).
4. The privacy text should say what is kept and for how long before anyone turns it on.

## Security notes

- File contents are only sent inside JSON and drawn by the viewer as text (CodeMirror document, React text nodes); nothing stored is ever served as a page from our origin, so a file cannot be sniffed into HTML or run.
- Download names are built from a slug of the title; the ZIP is re-packed, never passed through.
- Errors never include server text, the token or file contents.
- Tests: `backend/test/unit/zipKit.test.mjs`, `backend/test/unit/importProject.test.mjs`, `backend/test/integration/code-access.test.mjs`, `backend/test/integration/github-export-auth.test.mjs`, `web/src/lib/codeAccess.test.mts`, `worker/test/githubRepo.test.mjs`.
