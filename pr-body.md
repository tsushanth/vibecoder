## What

Gap: agent and testing quality. Five items, all behind flags that are off unless the variable is exactly `true`. Details, contracts, rollout order and the Android spec are in `docs/agent-testing-quality.md`.

| # | Item | State |
|---|------|-------|
| 1 | Real build progress (queued, generating, checking, repairing, ready, failed with the real reason) from worker to backend to the poll and the web stream | Built (worker, backend, web). Android is a spec only |
| 2 | The headless browser check records `passed`, `failed` or `skipped` with a reason (it still never changes whether the app ships); stored on the project; plain note for the creator | Built (worker, backend, web note). Android is a spec only |
| 3 | Plan step: the plan the creator reviewed now reaches the builder as the requirement list (smaller honest option) | Built. The larger option (editable plan whose items become the verified checklist, repair on failed items) is a spec |
| 4 | Reference picture: why it was ignored, pass-through for picture-capable models, plain note when it was not used | Built. No model is listed as picture-capable by default (see gaps) |
| 5 | Requirement checklist: deterministic extraction (no model call) and executed browser checks (button exists and clicks, form submits, writes to localStorage or the app database), pass / fail / unverified per project | Built |

Why the picture was ignored: the direct path (`runDirect`) took only the prompt, the picture was written to a file and a note that only the Claude CLI path reads, and the model client sends plain-text messages.

## Flags

Worker: `BUILD_STAGES_ENABLED`, `CHECK_STATUS_ENABLED`, `PLAN_USED_ENABLED`, `REFERENCE_IMAGE_ENABLED`, `REQUIREMENT_CHECKS_ENABLED`, and `DIRECT_VISION_MODELS` (comma list, empty by default).
Backend: `REAL_PROGRESS_ENABLED`, `BUILD_REPORT_ENABLED`, `PLAN_USED_ENABLED`.
Migration `20261129000000_projects_build_report.sql` (additive, with a down file) is NOT applied; the backend ignores a missing column.

With every flag off: the worker's generation and check code returned identical results and identical model requests to origin/main over 44 comparisons (success, repair, fall-through, failure, prose reply, static and full checks, with and without Chrome); the backend routes drop the new fields on arrival and add none on the way out (tests).

## Test evidence

- Worker, whole suite once (excluding the APK/Gradle tests): 618 pass, 0 fail, 0 skipped. New: 41 tests in `worker/test/quality` (pure parts, real Chrome probes, and 7 end-to-end tests that start the real worker against a local stand-in provider and API: flags off, all on, picture with and without a picture-capable model, an unrepairable build with the failed stage arriving before the failed callback, stream/web path, browser unavailable).
- Backend, whole unit and integration suites: 1035 pass, 0 fail. New: 7 unit and 14 integration tests (flag off identical, flag on stage/notes/report/plan, missing column never breaks a build or a project read, bad input dropped).
- Web: lib and i18n tests 230 pass (2 new); `tsc --noEmit` clean; eslint reports one error in `page.tsx` that is identical on origin/main.
- No network, no model calls, no deploy, no migration applied, no Gradle.

## Known gaps

- Android is a spec (section in the doc); old app versions keep working from `phase` and `error`, so they already show the real step and the real failure text once the flags are on.
- Tweaks, forks and the Claude CLI path do not emit stages or reports.
- Which models in the chain accept pictures is not documented in the repo and was not checked; the default list is empty, so the honest result today is the note "your reference picture was not used".
- Progress is in memory on one API machine; a poll that lands elsewhere falls back to the labelled estimated phase.
- The checklist is keyword based and English only; the database check can read as a false fail for apps that hold a table handle from load time. Results are data, never a gate.
- New user-facing wording (notes and failure reasons) is English and needs approval before the flags are turned on. Web visual check of the notes line not done.
- The worker files must be updated on the build host for any worker flag to take effect.

🤖 Generated with [Claude Code](https://claude.com/claude-code)
