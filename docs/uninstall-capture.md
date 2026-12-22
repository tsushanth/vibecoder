# Install lifecycle record and questions after a problem (Android, OFF by default)

Status 2026-12-11: built, tested on the JVM, **switched off**. Nothing is sent, scheduled or recorded in a build made without the three Gradle properties below.

Why it exists: Android sends an app no signal when it is uninstalled and gives it no chance to show a screen or send a request at that moment, so "capture the response at uninstall" is not possible. What works: a once-a-day record whose absence suggests an install is gone, and one optional question at the moments something went wrong. The design, server and reasoning are in `~/Documents/reports/uninstall-capture-1211/design.md`; the pattern is copied from ReadAloud (tsushanth/ListenAI#202).

## What is collected (exactly)

Only while the feature is on and the person has not turned it off (and, inside the EEA, UK and Switzerland, only after Allow). Heartbeat, `POST {base}/v1/heartbeat`, at most once per UTC day. A unit test pins this key list (`HeartbeatPayload.KEYS`):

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
| `basis` | `allow` or `notice` (how it came to be sent) |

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

A question is asked only while the feature is running for that phone. Even when no question is asked, the moment is remembered as `last_error` for the next daily record.

## Review card counters (Android 100, separate from the switch)

`lifecycle/RatingCounters.kt` adds 1 to an id-free daily counter in Supabase `app_lifecycle.prompt_counters` (app `vibebuild`,
family `pulse`, same endpoint and key, `POST /v1/signal` with `type` = `event` plus the UTC `day`) when the Play review card is
requested (`rating_ask`), finishes (`rating_card` shown / ignored) or the request fails (`rating_request_failed`), and when
"Enjoying VibeBuild?" is shown, answered yes/no or dismissed (`enjoy`, `enjoy_yes`, `enjoy_no`). Same triggers as GymLog #61 and
SurfSense #76. No install id, no version, no text. It does not wait for the switch or the notice, because nothing in it
identifies a person or an install; debug builds and Test Lab robots send nothing. The same events still go to Firebase/GA4.

## Switch and notice (owner decision 2026-12-11: notice-only, with an EEA/UK/Switzerland exception)

All of these must hold before anything runs (`LifecycleGate`):

1. `LIFECYCLE_BASE_URL` (https) and `LIFECYCLE_APP_KEY` compiled in. Empty by default.
2. `LIFECYCLE_DEFAULT` true (or the debug override). False by default.
3. Then, depending on where the phone is (`RegionGate`, from the SIM country, the network country and the locale region; all free to read, no permission):
   - **Outside the EEA, UK and Switzerland:** ON by default. A one-time, dismissible, non-blocking notice (a floating card, not a dialog) appears after sign-in and says what is sent, why, and that it can be turned off in Account. The daily record can start once the notice has been shown. Buttons: "Got it" or "Turn off". The Account switch shows ON and can be turned off at any time.
   - **Inside the EEA, UK or Switzerland, or country unknown (fails closed):** OFF until the person taps **Allow** on that same notice (buttons: "Allow" / "Not now"; "Not now" leaves it off and the notice is not shown again; the Account switch can still turn it on). If any one signal is one of those countries the phone counts as inside, even when another signal says otherwise.
   - Turning it off (the notice's "Turn off" or the Account switch) stops the daily job and deletes the install id, counters and anything waiting to be sent on the phone. The choice is final until the person turns it on again.
   - The heartbeat's `basis` field says which path: `allow` (Allow or the Account switch turned on) or `notice`.

VibeBuild has no analytics opt-in to reuse (Firebase Analytics, the Meta SDK and the TikTok SDK start with the app and the privacy policy says there is no switch), so this feature has its own choice (`ConsentState` in `lifecycle_flags` shared preferences, not backed up). While the feature is off, neither the notice nor the Account row exists. This feature does not change what the existing SDKs do.

Countries that must Allow (`RegionGate.ALLOW_REQUIRED`): the 27 EU members, Iceland, Liechtenstein, Norway, the UK (GB/UK) and its Crown dependencies (IM, JE, GG), Switzerland, and the EU's French overseas regions (GF, GP, MQ, RE, YT). Other territories of EEA states (for example Greenland, Aruba) are not listed. **This is a conservative engineering list, not legal advice.**

Strings: 25 (`lc_*`) in English and all 74 shipped languages. `lc_consent_*` is the Allow wording used inside the EEA/UK/Switzerland, `lc_notice_*` is the notice used elsewhere. **The 73 non-English texts are machine translations and need a native read before the feature is turned on** (the short buttons "Got it" and "Turn off" were chosen without any existing wording to reuse, so they are the likeliest to need a fix).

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

Permissions (owner decision 2026-12-11): WorkManager merges `RECEIVE_BOOT_COMPLETED` and `FOREGROUND_SERVICE`. `RECEIVE_BOOT_COMPLETED` is now ALLOWED (declared explicitly: a normal permission, no prompt) so the daily check-in is rescheduled after a reboot; `FOREGROUND_SERVICE` stays removed with `tools:node="remove"` (no foreground work). `DataDeletionTest` pins both. WorkManager's own services and receivers (not permissions) are added to the merged manifest.

## Delete my usage data (decided 2026-12-11)

Account, under the switch, only while capture is on: shows the install id (selectable, to copy or email us), asks to confirm, then `POST {base}/v1/delete {"app","iid"}` with `X-Report-Key`. The server deletes the install row and every answer for that id, answers 200 (also on a repeat, so it is idempotent) and refuses the id afterwards (HTTP 410 `{"ok":false,"deleted":true}` on the heartbeat and on answers). Only when the server confirms does the app switch capture off (`LifecycleReporter.setConsent(false)`: wipes the local id, counters and waiting answers). A failure changes nothing and can be retried. A 410 on the heartbeat or an answer does the same, so an id deleted by email also stops sending. Switching on again later creates a new random id with no link to the old one. Not covered: aggregate counts that carry no install id. Owner-only path by id: `sql/admin_delete_by_install_id.sql` in the report folder. Strings `lifecycle_delete_*` in English and all shipped locales (machine-translated, no native read).

## Play Data safety (draft, for when the switch is turned on)

Not yet submitted. The placement of items in Play Console's form is my best match and must be checked there. Everything below is in addition to what the form already says for Firebase Analytics, Meta, TikTok, RevenueCat and the failure reporter.

| Data (what we send) | Play type | Collected | Shared | Required or optional | Purposes |
|---|---|---|---|---|---|
| Random install id, sent daily and with answers | Device or other IDs | Yes | No (our own database, Supabase is our processor) | Optional: on by default after a notice outside the EEA, UK and Switzerland, only after Allow inside them; can be turned off in Account | Analytics; App functionality |
| Screens used (last screen) and number of app opens | App activity: App interactions | Yes | No | Optional (same as above) | Analytics |
| Last problem code (`build_failed` and so on) | App info and performance: Diagnostics | Yes | No | Optional (same as above) | Analytics; App functionality |
| App version, phone model, Android version, country and language from the phone's settings | App info and performance: Diagnostics | Yes | No | Optional (same as above) | Analytics |
| Answer choice to a question | App activity: Other actions | Yes, only if the person answers | No | Optional (same as above) | App functionality; Analytics |
| Optional typed note | App activity: Other user-generated content | Yes, only if the person types one | No | Optional (same as above) | App functionality |

Country is the phone's region setting, not a location, and the server does not store the IP address: do not declare it as Location for this feature.

Required vs optional: the daily record is on by default outside the EEA, UK and Switzerland (after a one-time notice) and can be turned off in Account, with the app fully usable either way, so "Optional" is the honest answer in my reading. Play's reviewers may read a default-on collection differently; if Play asks, the alternative is to declare it as not optional. Check the current Play wording before submitting.

Form answers that follow:
- Encrypted in transit: Yes (https only; the app also blocks cleartext).
- Users can request deletion: Yes, in the app (Account > Delete my usage data) and by email with the install id; the privacy text says how. Records also expire 400 days after the last daily record (answers 540 days). Aggregate counts with no install id are not deletable and are not personal data.
- Not sold, not used for advertising: Yes. This feature reads no advertising id. (The existing SDKs are a separate declaration.)
- Independent security review: unchanged.

## Turn-on checklist (owner decisions, in order)

1. Decide the privacy text and publish it with the flag: draft PR in kreative-koala-legal (section 28). Do not merge before the flag is on.
2. Native read of the 73 translated `lc_*` strings (at least the notice, the Allow text and the two buttons).
3. Register the app in Supabase (`app_lifecycle.apps`, id `vibebuild`, its own key) only when you say go. Not done.
4. Decide how the switch reaches phones: a release built with the three Gradle properties, or a new remote flag.
5. Submit the Data safety changes in Play Console before or with the release.
6. Done 2026-12-11: delete-by-install-id path (id shown in Account, server route live). Remaining: phone test of the Delete flow.
7. Test on the phone: the notice in both paths (a non-EEA SIM/locale and an EEA one), Account switch, one forced failure, one welcome-back (clear data and move the clock), airplane-mode answer then reconnect. Not done (no device use in this task).
