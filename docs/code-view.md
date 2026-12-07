# Code view and ZIP download

A read-only look at a project's current files, and the same files as a ZIP. Off by default.

## Switches

| Switch | Where | Turns on |
|---|---|---|
| `CODE_VIEW_ENABLED=1` | API (Fly secret) | `GET /api/projects/:id/code` and `GET /api/projects/:id/download`, for the project's creator |
| `CODE_VIEW_PUBLIC=1` | API | Also for anyone, on a project the creator has listed publicly. Needs `CODE_VIEW_ENABLED`. The web page does not offer this yet |
| `NEXT_PUBLIC_CODE_VIEW=1` | Web (build time) | Shows the "Code" section on the project page, for the creator |

With the API switch off the routes do not exist: the request is answered as before and no limiter or counter is touched.

## What is handed out

- The same files as any other copy of an app. Dot folders and files (`.well-known` excepted) and key or credential files are never included, for anyone, the creator included. A leftover reference picture is not included either.
- These rules run on the stored bundle before it is parsed, and again on the parsed names. A bundle that cannot be read as a ZIP but names a repository or environment file is not handed out at all.
- Platform files (`vibe.manifest.json`, `vibe.schema.json`, `vibe.jobs.json`) are shown to the creator only.
- Current version only. Earlier versions are not available here.
- Files travel inside JSON and are drawn as text. The ZIP is built fresh from validated paths and sent as an attachment with `nosniff`.

## Who may read

The creator, proved by their access token. An id in the request never counts. A private project answers 401 without a valid token and 404 to a signed-in stranger. With `CODE_VIEW_PUBLIC` on, a listed project also answers anyone.

## Limits

30 views and 20 downloads a minute per address, 30 a minute per signed-in person, at most 2 reads in flight per API process (others get 503 with `Retry-After`), a 60 second cache of the current files, large text files listed but not sent.

## Measured

`code_viewed` and `zip_downloaded` in `app_events` (source only, no file names or content).

## Tests

`backend/test/integration/code-view.test.mjs`, `backend/test/unit/zipKit.test.mjs`, `web/src/lib/codeAccess.test.mts`.
