# Install lifecycle record and questions after a problem (Android, OFF by default)

Status 2026-12-11: built, tested on the JVM, **switched off**. Nothing is sent, scheduled or recorded in a build made without the three Gradle properties below.

Why it exists: Android sends an app no signal when it is uninstalled and gives it no chance to show a screen or send a request at that moment, so "capture the response at uninstall" is not possible. What works: a once-a-day record whose absence suggests an install is gone, and one optional question at the moments something went wrong. The design, server and reasoning are in `~/Documents/reports/uninstall-capture-1211/design.md`; the pattern is copied from ReadAloud (tsushanth/ListenAI#202).

## What is collected (exactly)

Only if the person pressed Allow. Heartbeat, `POST {base}/v1/heartbeat`, at most once per UTC day. A unit test pins this key list (`HeartbeatPayload.KEYS`):

| Key | Content |
|---|---|
| `app` | `vibebuild` |
| `iid` | random UUID made on the phone, kept in `noBackupFilesDir` (not in Auto Backup, so a restore to a new phone starts a new one). Not the account id, email, advertising id or Android id |
| `ver`, `vc` | app version name and code |
| `os` | Android API level |
| `model` | phone model (up to 48 characters) |
| `country` | region from the phone's locale (two letters), not a location |
| `lang` | language from the phone's locale |
| `installed_day` | the day the app was first installed (`PackageInfo.firstInstallTime`, day precision) |
| `sessions` | how many times the app has been opened (counted on the phone) |
| `last_screen` | a fixed id: `create`, `apps`, `browse`, `account`, or a route name such as `project`, `preview`, `subscriptions`. Route arguments (project ids) never leave the phone |
| `last_error` | one of `build_failed`, `build_slow`, `preview_failed`, `publish_failed` |
| `basis` | `lifecycle_opt_in` |

Questions, `POST {base}/v1/signal` (server accepts `type` = `answer` or `event`):

- Answer: `app`, `type`, `form` (`friction` or `return`), `trigger`, `answer` (one fixed chip id), optional `note` (typed by the person, up to 500 characters, trimmed), `sig_id` (the same random install id, so an answer joins the record), `ctx` (`screen`, `error` from the fixed ids above), `app_version`, `os_sdk`, `locale`, and for the welcome-back question `days_bucket` (`14-29`, `30-89`, `90+`).
- Counter event: `app`, `type`, `form`, `trigger`, `event` (`shown`, `answered` or `dismissed`), `n`. No id, no text. Used to measure how many people see and answer a question.

Never sent: prompts, app ideas, app content, account id, email, name, advertising id, Android id, IP-derived data (the server does not store the IP).

## When a question may be asked

Only these moments (`Moment`), found in the code:

| Moment | Where |
|---|---|
| `build_failed` | `CreateViewModel.failBuild` (the build ended in the Failed state: server error, no id received, failed status) |
| `build_slow` | `CreateViewModel.failBuild(..., BUILD_SLOW)` when the 12 minute progress wait or the 5 minute "find my project" wait gives up. This is the "build took too long" case; there is no separate queue-position signal in the app |
| `preview_failed` | `ProjectDetailViewModel.loadPreview` (preview could not be created) and `UrlWebViewComposable` main-frame `onReceivedError` (the page did not load) |
| `publish_failed` | `CreateViewModel.publishProject` and `ProjectDetailViewModel.deployProject` (error or unsuccessful answer) |
| `return_after_inactivity` | first cold start 14 or more days after the previous one (`MainActivity.onCreate`) |

Limits (`PromptPolicy`, all unit tested): one question per app launch; at least 3 days between questions; 14 days of quiet after "Not now" or closing; "Don't ask again" is final; each moment at most twice; at most 6 questions per install in total. The dialog is never shown before sign-in and onboarding, and is dropped if the app goes to the background. The server adds its own backstop (5 answers per install per week, daily caps per app). One question, four fixed answers, an optional note.

Even when no question is asked, the moment is remembered as `last_error` for the next daily record.

## Switch and consent

All of these must hold before anything runs (`LifecycleGate`):

1. `LIFECYCLE_BASE_URL` (https) and `LIFECYCLE_APP_KEY` compiled in. Empty by default.
2. `LIFECYCLE_DEFAULT` true (or the debug override). False by default.
3. The person pressed Allow on the wording that names what is sent (`lc_consent_body`), or turned on the Account switch.

**VibeBuild has no analytics opt-in to reuse.** Firebase Analytics, the Meta SDK and the TikTok SDK start with the app and the privacy policy says there is no switch. So this feature has its own consent (`ConsentState` in `lifecycle_flags` shared preferences, not backed up), asked once the feature is on, after sign-in and onboarding, and changeable in Account (`LifecycleAccountSwitch`). While the feature is off, neither the dialog nor the Account row exists. Declining or turning it off cancels the daily work and deletes the on-phone id, counters and anything waiting to be sent. This feature does not change what the existing SDKs do.

Consent text, Account row, 5 questions and 11 answers: 23 strings (`lc_*`) in English and all 74 shipped languages. **The 73 non-English texts are machine translations and need a native read before the feature is turned on.**

## Build flags

```
./gradlew :app:assembleDebug \
  -PlifecycleDefault=true \
  -PlifecycleBaseUrl=https://shufmkocfnjnlwshqrue.supabase.co/functions/v1/lifecycle \
  -PlifecycleAppKey=<per-app key>
```

A release that should turn it on needs those three properties set where the release is built. There is no remote switch yet (VibeBuild has no config endpoint to carry one); a remote switch would need a small API change.

## Code map

`android/app/src/main/java/com/kreativekoala/vibecoder/lifecycle/`: `LifecycleState.kt` (state, recorder, ids), `Heartbeat.kt` (payload), `Http.kt` (sender), `LifecycleGate.kt` (switch and consent logic), `RiskPrompts.kt` (moments, policy, answer payloads), `RiskPromptsHost.kt` (app glue and sending), `LifecycleReporter.kt` (WorkManager, entry point). UI: `ui/lifecycle/LifecycleDialogs.kt`. Hooks: `VibeBuildApplication`, `MainActivity`, `VibeBuildNavGraph`, `MainScreen` (tab ids), `AccountScreen`, `CreateViewModel`, `ProjectDetailViewModel`, `WebViewComposable`.

No new permission. Adding WorkManager would have merged two (`RECEIVE_BOOT_COMPLETED`, `FOREGROUND_SERVICE`); the app manifest removes both with `tools:node="remove"` (the daily job is a plain network-constrained job; JobScheduler jobs survive a reboot at minSdk 26). Checked: the merged debug manifest's permission list is identical to main's. WorkManager's own services and receivers (not permissions) are added to the merged manifest.

## Play Data safety (draft, for when the switch is turned on)

Not yet submitted. The placement of items in Play Console's form is my best match and must be checked there. Everything below is in addition to what the form already says for Firebase Analytics, Meta, TikTok, RevenueCat and the failure reporter.

| Data (what we send) | Play type | Collected | Shared | Required or optional | Purposes |
|---|---|---|---|---|---|
| Random install id, sent daily and with answers | Device or other IDs | Yes | No (our own database, Supabase is our processor) | Optional (only after Allow; can be turned off in Account) | Analytics; App functionality |
| Screens used (last screen) and number of app opens | App activity: App interactions | Yes | No | Optional | Analytics |
| Last problem code (`build_failed` and so on) | App info and performance: Diagnostics | Yes | No | Optional | Analytics; App functionality |
| App version, phone model, Android version, country and language from the phone's settings | App info and performance: Diagnostics | Yes | No | Optional | Analytics |
| Answer choice to a question | App activity: Other actions | Yes, only if the person answers | No | Optional | App functionality; Analytics |
| Optional typed note | App activity: Other user-generated content | Yes, only if the person types one | No | Optional | App functionality |

Country is the phone's region setting, not a location, and the server does not store the IP address: do not declare it as Location for this feature.

Form answers that follow:
- Encrypted in transit: Yes (https only; the app also blocks cleartext).
- Users can request deletion: answer truthfully for now. Account deletion in the app does not delete this record (it is not linked to the account) and the app does not show the install id, so a person cannot yet ask for a specific record to be deleted. Records expire 400 days after the last daily record (answers 540 days). Do not tick "Yes" until a delete-by-install-id path and an install id shown in Account exist.
- Not sold, not used for advertising: Yes. This feature reads no advertising id. (The existing SDKs are a separate declaration.)
- Independent security review: unchanged.

## Turn-on checklist (owner decisions, in order)

1. Decide the privacy text and publish it with the flag: draft PR in kreative-koala-legal (section 28). Do not merge before the flag is on.
2. Native read of the 73 translated `lc_*` strings (at least the consent body).
3. Register the app in Supabase (`app_lifecycle.apps`, id `vibebuild`, its own key) only when you say go. Not done.
4. Decide how the switch reaches phones: a release built with the three Gradle properties, or a new remote flag.
5. Submit the Data safety changes in Play Console before or with the release.
6. Decide whether to add a delete-by-install-id path (show the id in Account) before this goes to many users.
7. Test on the phone: consent dialog, Account switch, one forced failure, one welcome-back (clear data and move the clock), airplane-mode answer then reconnect. Not done (no device use in this task).
