# VibeBuild release checks (`com.kreativekoala.vibecoder`)

Run before every Play release, on one phone: S22 (R5CT61VZ33V, 3-button nav) preferred, else Pixel 9 (41111FDAP0005H, gesture nav). About 10-15 minutes.
Test the `.prtest` build (`com.kreativekoala.vibecoder.prtest`: release config from the same commit as the AAB, built with `-I ~/Documents/reports/release-checks/prtest.init.gradle`). Never touch the owner's Play install of `com.kreativekoala.vibecoder`. Google sign-in cannot complete on a sideloaded build: use an email or throwaway test account.
Record the result with `~/.claude/scripts/release-check-record.py` (see `~/Documents/reports/release-checks/README.md`). Use the check ids below (F1..F10, C1.., X1..) as the `name` prefix, e.g. `F2 offline on launch`.
Pass everywhere means: no crash or ANR, every tap visibly does something, no raw `HTTP 4xx` / exception text, nothing tappable under the status or nav bar.

```sh
P=com.kreativekoala.vibecoder.prtest; S=$(~/.claude/scripts/phone-serial.sh R5CT61VZ33V)   # or 41111FDAP0005H
adb -s $S shell cmd connectivity set-chain3-enabled true                 # block THIS app's network (never airplane mode / Wi-Fi off)
adb -s $S shell cmd connectivity set-package-networking-enabled false $P
adb -s $S shell cmd connectivity set-package-networking-enabled true $P   # unblock, then: set-chain3-enabled false
adb -s $S shell cmd uimode night yes                                     # dark mode; 'night no' to undo
adb -s $S shell cmd locale set-app-locales $P --locales de-DE            # German for this app only; omit --locales to reset
adb -s $S logcat -b crash -d | grep $P                                   # must be empty at the end
```

## 1. Fixed matrix (always run)

| id | Check | How | Pass |
|---|---|---|---|
| F1 | Cold start, fresh install | `adb uninstall $P` (the .prtest copy only), install the .prtest APK from the release commit, launch | first screen within 5 s, onboarding reaches the main screen, no crash |
| F2 | Offline on launch | block network, force-stop, launch | Apps list: "Couldn't load..." + Retry, never a blank page; no spinner over 10 s |
| F3 | Offline mid-action | Build an app, open the preview, block, Publish: the error dialog over the preview | the message shows within 15 s; the control works again after unblocking; no duplicate or lost data |
| F4 | Permission refused for good | POST_NOTIFICATIONS: build-ready notification offer. Deny twice ("Don't allow" both times), or `pm revoke` + `pm set-permission-flags $P <perm> user-fixed` | the tap says access is off and offers a way to Settings (app info); after allowing, the feature works |
| F5 | No app to open a link | disable browsers: `pm disable-user --user 0 com.android.chrome` (+ `com.sec.android.app.sbrowser` on S22); tap Project page > Open (published app link); re-enable with `pm enable` | a message such as "No app on this phone can open this", no crash |
| F6 | Expired / invalid session | sign in with a throwaway test account, then invalidate it server-side (delete the account or its sessions), relaunch, use Apps list, project page, Create / Publish | sign-in screen or a "sign in again" message; no raw 401/403, no blank screen, no silent tap |
| F7 | Nav bar (3-button on S22, gesture on Pixel 9) | on every screen visited in this run, look at the bottom and top edges; screenshot the main screen and one sheet/dialog | no button, field or last list row under or behind the nav or status bar; lists scroll clear of it |
| F8 | Dark mode | `cmd uimode night yes`, relaunch, repeat C1 | all text and icons readable, dialogs and paywall included |
| F9 | German (long text) | `cmd locale set-app-locales $P --locales de-DE`, relaunch, open the C-flow screens | no clipped or overlapping button/tab/dialog text; reset afterwards |
| F10 | Random-tap crash sweep (stands in for the pre-launch report) | `adb -s $S shell monkey -p $P --throttle 300 --pct-syskeys 0 -v 1500` on the .prtest package only (`--pct-syskeys 0` keeps it off system settings). Signed in only with the throwaway test account, never a real one. | the run completes; no `CRASH` / `ANR` in its output and `logcat -b crash` has nothing for $P |

## 2. Core flows

| id | Flow | Steps | Pass |
|---|---|---|---|
| C1 | Create an app | Create > describe a todo app > Done/Create | build progresses and the preview opens |
| C2 | Publish | Preview > Publish > name it | a link is shown; Open loads it |
| C3 | Change an app | Project page > ask for a change | the change builds; on a server-deleted app a snackbar says it isn't available (#753) |
| C4 | Relaunch | Force-stop, reopen, open the deck chat | no stale "Your app is ready" for an app not just built |
| C5 | Errors are words | Any failure seen in this run | no raw "HTTP 404: ..." text in chat or dialogs |

## 3. Changed in this release

Filled in by the release agent from the PRs since the last Play release (`git log <last-release-tag-or-sha>..HEAD --merges`). One row per user-visible change; ids X1, X2, ...

| id | PR | Change | Steps | Pass |
|---|---|---|---|---|
2.8.24 (124), since 2.8.22 (122) `0f3560b7` (123 was never uploaded):

| id | PR | Change | Steps | Pass |
|---|---|---|---|---|
| X1 | #794 | Preview/Publish on an app still building | Start a build, go to My Apps while it is building, open that app, tap Preview and Publish | no "Couldn't create preview" / error dialog: the "Building your app..." card with OK shows; after the build finishes, Preview opens |
| X2 | #785 | navigation-compose 2.9.8 (predictive back crash) | Cancelled (start and release back) and full back swipes on project page, Account, a sheet, the preview | no crash; cancelled swipes stay on the screen |
| X3 | #776, #784 | Startup timing + watchdog, native-crash report | Cold start and relaunch | no visible change; app starts normally |
| X4 | #771, #779 | Failures shown in words (Create/change, Publish, delete) | Offline Create, offline Publish, delete with a dead session | our own sentence ("We couldn't build your app just now...", "check your connection", "sign in"), never "Unable to resolve host" / "HTTP 401" / "HTTP 500" |
| X5 | #513 | My Apps empty state has a Create button | New account with no apps: My Apps | empty message + Create button, which opens the Create tab |
| X6 | #770 | Fix-notice card (inert) | Whole run | no notice card shows |
| X7 | this PR | Account: Theme and About rows are information, not taps | Account > tap Theme, tap About | no arrow on them and nothing pretends to be tappable; other rows still open |
