# VibeBuild (repository name: vibecoder)

**Describe an app in plain language and VibeBuild builds it as a self-contained web app you can preview, change by chat, and publish to a link.**

Clients: an Android app (`android/`), a web app (`web/`, https://vibebuild.cc) and a Telegram bot. All use the same API (`backend/`).

---

## Key features

- **Describe and build** - one generation pass writes the whole app (HTML, CSS, JavaScript), then automatic checks run: syntax and policy checks, an attempt to run it in a headless browser, and a scan for hard-coded secrets. If a check fails, a repair pass follows.
- **Live preview** - the app opens in a preview as soon as the build finishes.
- **Chat-based changes** - ask for a change in words; every change is saved as a version you can go back to. There is no code editor in the clients.
- **Publish** - one step publishes to `https://<name>.vibebuild.cc`. A custom domain can be added (the publish dialog shows the DNS record to set up), and an Android APK that opens the published app can be exported.
- **Explore and remix** - apps whose creators chose to list them appear on Explore, and any listed app can be forked.
- **Free for now** - no card; fair-use limits of 30 builds a day and 50 changes per project.

---

## Architecture

- **Android app** (`android/`): Jetpack Compose client.
- **Web app** (`web/`): Next.js client.
- **Backend** (`backend/`): Express API (accounts, projects, builds, publishing, browse).
- **Worker** (`worker/`): runs builds and the checks above on a separate machine.
- **Deploy server** (`deploy-server/`): serves published apps from storage on `*.vibebuild.cc` and custom domains.
- **Platform** (`platform/`): optional services a generated app can call (sign-in, per-app database, file storage, scheduled jobs, AI).
- **Supabase**: PostgreSQL database and file storage.

---

## Local development

Each service has its own `package.json`; run `npm install` in the folder first.

| Service | Folder | Run | Tests |
|---|---|---|---|
| API | `backend/` | `npm run dev` | `npm test` |
| Build worker | `worker/` | `node server.js` | `node --test test/` |
| Deploy server | `deploy-server/` | `npm run dev` | `npm test` |
| Web app | `web/` | `npm run dev` | `npm test` (needs a Node version that runs `.mts` files, such as 22 or newer) |
| Android app | `android/` | Gradle (`./gradlew`) | `./gradlew test` |

Before pushing, also run the claims check: `node --test web/src/lib/claims.test.mts` (it fails when a public claim that was removed because it was untrue comes back; see the comments in that file).

Database changes are SQL files in `backend/supabase/migrations/` (with rollbacks in `backend/supabase/rollback/`). Environment variables and secrets are listed in `CLAUDE.md` and in each service's own docs under `docs/`; never commit them.

---

## Pricing

VibeBuild is free while we grow, and all features are included. There is no paywall and no Pro plan today. Fair-use limits (30 builds a day and 50 changes per project by default) keep things fair for everyone, and pricing may change in the future.

The billing code (Stripe, RevenueCat, subscription tiers) is still in the repo but is switched off by a single flag: `VIBEBUILD_ALL_FREE` on the backend, `NEXT_PUBLIC_VIBEBUILD_ALL_FREE` on the web, and `Monetization.ALL_FREE` on Android.

---

## Project structure

```
vibecoder/
├── android/          # Android app (Jetpack Compose)
├── web/              # Next.js web app
├── backend/          # Express API, migrations in backend/supabase
├── worker/           # build worker
├── deploy-server/    # serves published apps
├── platform/         # services a generated app can call
├── sms-bot/          # SMS and WhatsApp bot
└── docs/             # service notes
```

There is no published iOS app; the `ios/` folder holds an early client that is not maintained.

---

## Contributing

This repository is public. For questions, open an issue.

---

## License

Proprietary - All rights reserved.
