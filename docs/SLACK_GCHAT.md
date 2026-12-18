# VibeBuild in Slack and Google Chat

People build apps from Slack or Google Chat the same way they do from Telegram:

* `/vibebuild a lunch picker for the team`, or `@VibeBuild a lunch picker for the team`, or a DM to the app, builds an app. The app
  posts a status message, updates it while the build runs, then posts a card: the title, the live link, a preview picture when
  one is ready, and three buttons: **Open live preview**, **Open in VibeBuild**, **Remix**.
* A reply in the card's thread changes that app. In Slack, mention the app (`@VibeBuild make the buttons blue`), or reply in
  the DM thread. In a Google Chat space, reply in the thread. In a Google Chat DM, any plain message after a build changes the
  app built last, and `/vibebuild <idea>` always starts a new one. Only the person who built the app can change it.
* **Remix** makes a private copy for whoever tapped it. That person can open it in VibeBuild, or reply in the same thread to
  change their copy. A copy has no live link until its owner publishes it from VibeBuild.
* `/vibebuild link` connects the chat identity to a VibeBuild account. It uses the same one-time codes as the Telegram bot: open
  the link, sign in, then send `/vibebuild link ABC123`. Until then a person builds as an anonymous chat user, with 3 builds a
  day. Apps built before linking move to the account. `/vibebuild help` lists all this.

Code: `backend/lib/chatapps/` (core.js shared, slack.js, gchat.js, store.js), `backend/routes/chatapps.routes.js`. The apps run
inside `vibecoder-api` next to the Telegram bot. Builds, changes and copies go through the API's own routes
(`/api/projects/generate`, `/:id/tweak`, `/:id/fork`) with the same limits and cost checks as the apps. All bot text comes from
`backend/lib/telegram/strings.js` (29 languages; the new chat keys are machine-translated, like the other non-Android strings).
Language: Slack uses the person's Slack locale; Google Chat uses the event's user locale.

**Privacy.** Message text goes to the build routes and nowhere else. The chat tables store only ids:
* `chat_identities`: chat identity to VibeBuild account.
* `chat_app_threads`: thread to app, per person.
* `chat_app_active`: the build being followed, deleted when it ends.
`channel_events` gets the same allow-listed counters as Telegram (channel `slack` or `gchat`), never text.

**Request checks.** Slack: Bolt checks `X-Slack-Signature` (HMAC-SHA256 of the raw body with the signing secret, requests older
than 5 minutes refused) before anything runs. Google Chat: every request's `Authorization: Bearer` token is checked with
google-auth-library against Google's certificates, with issuer `chat@system.gserviceaccount.com` and audience = the project
number. Anything else gets 401.

## Switches

Both are **off** today. Each answers `503 {"error":"disabled"}` until its switch is exactly `true`. If the switch is on but a
secret is missing or malformed, it answers `503 {"error":"not configured"}`.

| Switch | Needs (Fly secrets on `vibecoder-api`) |
|---|---|
| `SLACK_ENABLED` | `SLACK_SIGNING_SECRET`, `SLACK_BOT_TOKEN` |
| `GCHAT_ENABLED` | `GCHAT_PROJECT_NUMBER`, `GCHAT_SERVICE_ACCOUNT_JSON` |

Account linking also needs `TELEGRAM_ROUTES_ENABLED=true`, which is already set, because the `/connect` page mints its codes
through `/api/telegram/connect`. All seven names are NEW secrets. None of them exists on Fly today, so setting them overwrites
nothing.

## What only the owner can do

### Slack (about 10 minutes)

1. Go to https://api.slack.com/apps -> **Create New App** -> **From an app manifest** and pick the workspace.
2. Paste the contents of `slack-app-manifest.yml` (repo root) -> **Next** -> **Create**. Slack may report the request URL as not
   verified. That is expected until step 5.
3. **Basic Information** -> **App Credentials** -> copy the **Signing Secret**.
4. **Install App** (or **OAuth & Permissions**) -> **Install to Workspace** -> **Allow** -> copy the **Bot User OAuth Token**. It
   starts with `xoxb-`.
5. Set the secrets. This restarts the API, as any secret change does:
   ```bash
   flyctl secrets set -a vibecoder-api \
     SLACK_SIGNING_SECRET='<signing secret from step 3>' \
     SLACK_BOT_TOKEN='<xoxb- token from step 4>' \
     SLACK_ENABLED=true
   ```
6. Back in the Slack app settings: **Event Subscriptions** -> next to the Request URL, click **Retry** (or re-save). It should show
   **Verified**. Do the same under **Interactivity & Shortcuts** if Slack asks.
7. Try it: in any channel, `/vibebuild a lunch picker for the team`. For private channels, first `/invite @VibeBuild`.

Turn it off again: `flyctl secrets set -a vibecoder-api SLACK_ENABLED=false`.

### Google Chat (about 15 minutes, needs a Google Workspace account)

1. Google Cloud console (https://console.cloud.google.com): create a project or pick one. On the project dashboard, or in
   **IAM & Admin -> Settings**, copy the **Project number**. It is all digits, and it is not the project ID.
2. **APIs & Services -> Library**: enable the **Google Chat API**.
3. **IAM & Admin -> Service accounts -> Create service account** (for example `vibebuild-chat`). It needs no roles. Open it ->
   **Keys -> Add key -> Create new key -> JSON**, and keep the downloaded file safe. If the organisation policy
   `iam.disableServiceAccountKeyCreation` blocks this, a Workspace admin has to allow it for this project.
4. **APIs & Services -> Google Chat API -> Configuration**:
   * App name `VibeBuild`, an avatar URL (for example `https://vibebuild.cc/icon-512.png`), and a description.
   * If the page shows **Build this Chat app as a Google Workspace add-on**, leave it **unchecked**. The endpoint speaks the Chat
     API's own event format.
   * Interactive features: on. Functionality: **Receive 1:1 messages** and **Join spaces and group conversations**.
   * Connection settings: **HTTP endpoint URL** = `https://vibecoder-api.fly.dev/api/gchat/events`.
   * Authentication Audience: **Project Number**.
   * Commands (or Slash commands): add `/vibebuild`, command ID `1`, description `Build an app from a description`.
   * Visibility: the people or groups who should see it (for example your own address first).
   * **Save**.
5. Set the secrets. Pass the whole JSON file as one value:
   ```bash
   flyctl secrets set -a vibecoder-api \
     GCHAT_PROJECT_NUMBER='<project number from step 1>' \
     GCHAT_SERVICE_ACCOUNT_JSON="$(cat /path/to/the-key-from-step-3.json)" \
     GCHAT_ENABLED=true
   ```
   Base64 of the file is also accepted, if pasting multi-line JSON is awkward.
6. Try it: in Google Chat, **New chat** -> find **VibeBuild** -> `/vibebuild a habit tracker`. In a space: add the app, then
   `@VibeBuild a lunch picker`.

Turn it off again: `flyctl secrets set -a vibecoder-api GCHAT_ENABLED=false`.

## Checks after turning one on

* `flyctl logs -a vibecoder-api | grep -E '\[slack\]|\[gchat\]|chatapps'` shows no `tables missing` line, because the migration
  `20261216000000_chat_apps.sql` is applied.
* `channel_events` rows with `channel in ('slack','gchat')` appear (`build_queued`, `build_finished`, `tweak_finished`,
  `remix_done`, ...).

## Known limits (single-workspace setup)

* Slack runs on one bot token, so it works in the one workspace it was installed to. Other workspaces need the OAuth
  installation flow (see the Marketplace list below).
* A build that is running during a deploy is picked up again by the next process. A change (tweak) that is running during a
  deploy is lost, and the person has to send it again.
* Builds made with `/vibebuild` never come back as a question. They build directly, without the question flow the Telegram bot
  has.
