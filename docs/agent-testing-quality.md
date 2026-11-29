# Build quality: real progress, visible checks, reviewed plan, reference picture, requirement checklist

Everything here is behind a flag that is OFF unless the variable is exactly `true`. With every flag off, builds, the progress poll, the build callback and the project read behave exactly as before (flag-off tests cover the worker generation and check code, the progress poll, the build callback and the project read).

## What changed and what did not

| # | Item | Status | Flag(s) |
|---|------|--------|---------|
| 1 | Real build progress (queued, generating, checking, repairing, ready, failed with the real reason) | Implemented: worker, backend, web. Android is a spec (below) | worker `BUILD_STAGES_ENABLED`, backend `REAL_PROGRESS_ENABLED` |
| 2 | The browser check says whether it ran (`passed`, `failed`, `skipped` with a reason), stored on the project, with a plain note for the creator | Implemented: worker, backend, web. Android is a spec | worker `CHECK_STATUS_ENABLED`, backend `BUILD_REPORT_ENABLED` |
| 3 | Plan step | Smaller honest option implemented: the plan the creator reviewed is used by the builder. The larger option is a spec (below) | worker `PLAN_USED_ENABLED`, backend `PLAN_USED_ENABLED` |
| 4 | Reference picture | Implemented as pass-through to models the operator lists as picture-capable, plus a plain note when the picture was not used. Which models accept pictures is not documented in the repo, so the default list is empty | worker `REFERENCE_IMAGE_ENABLED`, `DIRECT_VISION_MODELS` |
| 5 | Requirement checklist | Implemented: deterministic extraction and executed browser checks, stored per project | worker `REQUIREMENT_CHECKS_ENABLED`, backend `BUILD_REPORT_ENABLED` |

None of the new checks decides whether an app is delivered. A skipped, failed or unverified item changes what is recorded and shown, never what ships.

## Contract

### Worker to backend: stage events (flag `BUILD_STAGES_ENABLED`)

For a build with a callback, the worker POSTs each stage to the existing route `POST /api/projects/:id/progress` (the URL is the callback URL with `/build-complete` replaced by `/progress`; header `x-worker-secret`). Events are sent in order, never block the build, and a lost event only means a less detailed progress bar.

```
{ stage: "generating" | "checking" | "repairing" | "failed",
  phase: "generate" | "validate" | "fix" | "failed",   // the names shipped clients already understand
  message, detail, percent,
  reason?: { code, message } }                          // only on "failed"
```

A build streamed to the web client gets the same fields on its `status` events. A failed build sends the `failed` stage (with its reason) before the failed callback, and the callback's `error` text is the same plain reason.

Failure reason codes: `check_failed`, `scan_failed`, `provider_error`, `declined_text`, `no_files`, `budget`, `timeout`, `worker_error`.

### Backend to clients: progress poll (flag `REAL_PROGRESS_ENABLED`)

`GET /api/projects/:id/progress` keeps every existing field with the same meaning. With the flag on it adds:

| Field | When | Meaning |
|-------|------|---------|
| `stage` | building: worker reported; first 15 s with no report: `queued`; ready: `ready`; failed: `failed` | exact step |
| `stageSource` | always with the flag on | `worker` (reported), `backend` (handed to the worker a moment ago), `estimated` (nothing reported; `phase` is the old timer-derived guess and there is no `stage`) |
| `reason` | failed, when the worker reported one | `{ code, message }` |
| `error` | failed with a reported reason | the reason's plain message (otherwise the old text) |
| `notes`, `checkStatus` | ready, first poll after the build | see the report below |

The old timer-derived phases remain the fallback whenever `stage` is absent (old worker, lost events, a second API machine that never saw the events).

Because `phase` keeps the old names, a client that has never heard of `stage` already shows the real step and the real failure text.

### Build report (flag `BUILD_REPORT_ENABLED`, worker flags above)

The worker adds `report` to the ready callback (and to the `result` event of a streamed build):

```
{ v: 1,
  check?: { status: "passed" | "failed" | "skipped", reason: string | null },
  image?: { used: boolean, reason: string | null },
  plan?: { used: true, items: number },
  requirements?: [{ id, kind, text, source: "prompt" | "plan", status: "pass" | "fail" | "unverified", detail }] }
```

The backend checks and clips it, stores `check_status`, `check_reason` and `build_report` on the project (migration `20261129000000_projects_build_report.sql`, additive; NOT applied by this change; a failed write is logged once and ignored) and returns it from `GET /api/projects/:id` as `project.buildReport`:

```
{ checkStatus, checkReason, notes: [{ code, text }], requirements: [...], planUsed }
```

`notes` are plain sentences the backend builds from codes (the worker never sends free text for them): one when the browser check was skipped, one when a reference picture was not used. Skip reasons: `no_browser_configured`, `browser_library_missing`, `browser_launch_failed`, `timeout`, `harness_error`. Picture reasons: `model_without_image_input`, `image_too_large`, `image_unreadable`.

### Reviewed plan (flag `PLAN_USED_ENABLED` on backend and worker)

`POST /api/projects/generate` accepts an optional `plan` (`{ summary, features[], style }`, the shape `/plan` returns). With the flag on, the backend normalises it and forwards it to the worker; the worker adds it to the new-app request as the list of requirements and tells the builder to build the closest safe, self-contained version of anything a single-file app cannot deliver (and to say so inside the app). The web client sends the plan when the person presses Build on the plan screen. Tweaks and forks do not use it.

## Why the plan is used, not just relabelled

The plan was display-only: the build request carried only the original prompt, so the screen promised a plan the builder never saw. Two ways to make that honest:

* Remove the claim (relabel or drop the step). This is a client change in two apps with 26 languages of text, and it throws away the only place where the creator and the builder could agree on what is being built.
* Use the plan. Small server change, no new text in the clients.

A review of generated plans found items the platform cannot deliver (a local payment rail, features nobody asked for). Feeding those to the builder unchanged would make the app promise them, so the request carries an explicit rule to build the closest deliverable version instead of faking the item. The plan prompt itself should also stop proposing undeliverable items (see the larger option).

### Larger option (spec, not built): an editable plan that becomes the test list

1. `/plan` returns items with a type (button, form, saves-data, shared-data, other) and only items the platform can deliver; the plan prompt answers in the language of the idea.
2. The clients let the creator edit, remove and add items. The edited list is sent as `plan` and stored with the project.
3. Each item that has a deterministic executed check (section below) is run against the finished app; the results come back as the checklist the app is verified against and are shown beside the plan ("3 of 4 checked and working, 1 not checked").
4. A failed item can be sent to the repair pass as a problem, with a cap of one repair call so cost stays flat. This changes delivery behaviour, so it needs its own flag and a measured false-failure rate first.
5. Measures: share of items checked, share passing, share of repair passes that fix a failed item.

## Requirement checklist

`worker/lib/requirements.js`. No model call.

* Extraction reads clauses of the prompt (and plan features) and keeps the ones that name a testable kind or contain an ask word. Kinds: `button` (an optional quoted label), `form`, `storage` (saves on the device), `db` (the app database), `other` (listed, not testable). At most 12 items. Keywords are English: a prompt in another language yields few or no testable items, and those are listed as `unverified`, never as a pass.
* Executed checks run after the build has passed its normal checks, in the same isolated headless browser (app served from memory, no outside traffic), one fresh page per distinct check, 20 s budget in total:
  * button: a visible enabled control (carrying the label if one was given) exists and clicking it raises no error;
  * form: a real form submits (a `submit` event fires), or, with no form element, filling the inputs and clicking the buttons changes the page;
  * storage: using the controls writes to `localStorage` (writes made while the page loads do not count);
  * db: needs the app database enabled for the build (otherwise `unverified`); passes when using the controls makes a `vibe.db` insert, update or delete. An app that never uses the database fails with the plain detail that its data stays on the device.
* Output is stored per project in `build_report.requirements`: the data a later improvement loop can read (which asks tend to fail, which kinds are never checkable).

## Rollout order

1. Apply the migration (needed only for the stored report).
2. Backend `REAL_PROGRESS_ENABLED` and `BUILD_REPORT_ENABLED` first: they only read what the worker sends, so nothing changes until the worker flags are on.
3. Worker flags one at a time: `BUILD_STAGES_ENABLED`, `CHECK_STATUS_ENABLED`, then `REFERENCE_IMAGE_ENABLED`, `PLAN_USED_ENABLED`, `REQUIREMENT_CHECKS_ENABLED`. The checklist adds up to 20 s of browser time to a build: watch build duration and the worker's four-build limit before leaving it on.
4. `DIRECT_VISION_MODELS` stays empty until someone has confirmed that a model in the chain accepts pictures; until then the note "reference picture was not used" is the honest result.
5. The flags only take effect once the updated worker files are on the build host.

## Android spec (not built here)

Everything below is optional for old app versions: they keep working from `phase` and `error`.

1. `ProjectProgress`: add `stage: String? = null`, `stageSource: String? = null`, `reason: ProgressReason? = null` (`code`, `message`), `notes: List<BuildNote>? = null` (`code`, `text`), `checkStatus: String? = null`. All defaulted, as the class already requires.
2. Build screen: when `stage` is present, show the step from `stage` (queued shows "Waiting for a builder", generating, checking, repairing); when absent or `stageSource == "estimated"`, show today's phase text. Add translated strings for the new step names to all `values-*` folders (the locale parity test requires it); do not show server English text in other languages.
3. Failure: show `reason.message` when present. For a non-English app, map `reason.code` to a translated string and fall back to the server text only for unknown codes.
4. Ready: if `notes` is non-empty (poll) or `project.buildReport.notes` is non-empty (project read), show them on the ready screen and on the project page, translated by `code` (`check_skipped:*`, `image_not_used:*`), with the server text as the fallback.
5. Create screen with a reference picture: send the `plan` back with the build request when the plan screen was shown (`beginBuild()` currently sends only the prompt).
6. Tweaks do not carry stages or notes yet; the tweak path needs the same stage events from the worker first.

## Known gaps

* The stage events and the report cover new builds. Tweaks, forks and the Claude CLI path do not emit them (the CLI path is off by default).
* Progress is held in memory on one API machine. With two machines a poll can land on a machine that never saw the events and falls back to the estimated phase, which is labelled as such.
* The `db` check only sees writes made through `vibe.db` calls made after the page has loaded and the controls were used; an app that holds a table handle from load time can read as a false fail. Results are data, not a gate.
* The checklist is keyword based and English only. It will miss asks it does not recognise and cannot judge whether a visual or content ask was met.
* Which models in the generation chain accept pictures is not documented in the repo and was not checked over the network. Pictures are sent only to models listed in `DIRECT_VISION_MODELS`, capped at 4 MB, with the type checked from the bytes.
* The plain note texts and the failure messages are new user-facing English wording and need approval before the flags are turned on.
* Web checks: the type check passes; a visual check of the notes line was not done.
