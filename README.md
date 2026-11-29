# VibeBuild (repository name: vibecoder)

**Describe an app in plain language and VibeBuild builds it as a self-contained web app you can preview, change by chat, and publish to a link.**

Clients: an Android app (`android/`), a web app (`web/`, https://vibebuild.cc) and a Telegram bot. All use the same API (`backend/`).

---

## Key features

- **Describe and build** - one AI model call writes the whole app (HTML, CSS, JavaScript), then automatic checks run: syntax and policy checks, a run in a headless browser, and a scan for hard-coded secrets. If a check fails, the model gets one repair attempt.
- **Live preview** - the app opens in a preview as soon as the build finishes.
- **Chat-based changes** - ask for a change in words; every change is saved as a version you can go back to. There is no code editor in the clients.
- **Publish** - one step publishes to `https://<name>.vibebuild.cc`. A custom domain can be connected, and an Android APK that opens the published app can be exported.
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

The setup steps below date from an earlier iOS-based version of the project and are out of date. Treat them as history until they are rewritten.

---

## 🚀 Quick Start

### Prerequisites

- Node.js 18+
- Xcode 15+ (for iOS development)
- Supabase account (free tier works)
- Firebase project
- Claude Code CLI Pro subscription (for worker)
- Fly.io account (for deployment)

### 1. Database Setup

```bash
# Create Supabase project at https://supabase.com
# Run the migration script in Supabase SQL Editor
cat database_migration.sql | pbcopy
# Paste and run in Supabase dashboard
```

### 2. Firebase Setup

```bash
# Create Firebase project at https://console.firebase.google.com
# Enable Authentication > Sign-in providers: Apple, Google
# Download GoogleService-Info.plist to ios/VibeCoder/
# Get Firebase web config for backend
```

### 3. Backend Setup

```bash
cd backend
npm install

# Create .env file
cat > .env <<EOF
SUPABASE_URL=https://your-project.supabase.co
SUPABASE_ANON_KEY=your-anon-key
WORKER_URL=http://localhost:3456
WORKER_SECRET=vibecoder-worker-secret-2024
DEPLOY_SERVER_URL=http://localhost:4000
STRIPE_SECRET_KEY=sk_test_...
PORT=8080
EOF

# Start backend
npm run dev
```

### 4. Worker Setup

```bash
cd ../worker
npm install

# Create .env file
cat > .env <<EOF
WORKER_PORT=3456
WORKER_SECRET=vibecoder-worker-secret-2024
GITHUB_PAT=ghp_your_github_pat
GITHUB_ORG=YourGitHubOrg
EOF

# Ensure Claude Code CLI is installed and authenticated
claude --version  # Should show version

# Start worker
npm run dev
```

### 5. Deploy Server Setup

```bash
cd ../deploy-server
npm install

# Start deploy server
PORT=4000 npm start
```

### 6. iOS App Setup

```bash
cd ../ios

# Install dependencies
# Add Firebase to Podfile if needed, or use Swift Package Manager

# Open in Xcode
open VibeCoder.xcodeproj

# Update Constants.swift with your backend URL
# Add GoogleService-Info.plist to Xcode project
# Configure signing & capabilities
# Run on simulator or device
```

---

## 💰 Pricing

VibeBuild is free while we grow, and all features are included. There is no paywall and no Pro plan today. A fair-use limit on builds per day keeps things fair for everyone, and pricing may change in the future.

The billing code (Stripe, RevenueCat, subscription tiers) is still in the repo but is switched off by a single flag: `VIBEBUILD_ALL_FREE` on the backend, `NEXT_PUBLIC_VIBEBUILD_ALL_FREE` on the web, and `Monetization.ALL_FREE` on Android.

---

## 📁 Project Structure

```
vibecoder/
├── backend/                # Express.js API server
│   ├── config/            # Database, constants
│   ├── middleware/        # Error handling
│   ├── routes/            # API routes (projects, coins, deploy, auth)
│   ├── services/          # Business logic (coins, payouts)
│   └── server.js          # Entry point
├── worker/                # Claude Code CLI worker
│   └── server.js          # build worker
├── deploy-server/         # Static hosting server
│   └── server.js          # Serves *.vibecoder.app
├── ios/VibeCoder/         # iOS app (SwiftUI)
│   ├── App/              # App entry, navigation
│   ├── Auth/             # Firebase Auth (Apple/Google sign-in)
│   ├── Create/           # Project creation + SSE progress UI
│   ├── Editor/           # Code editor (Runestone)
│   ├── Preview/          # WKWebView live preview
│   ├── Chat/             # Conversational refinement
│   ├── Projects/         # My projects list
│   ├── Browse/           # Community discover/fork
│   ├── Monetization/     # CoinManager (StoreKit 2)
│   ├── Shared/           # ZipExtractor, NetworkManager
│   └── Models/           # Data models
└── database_migration.sql # Supabase schema + stored procedures
```

---

## 🛠️ Development

### Run All Services

```bash
# Terminal 1 - Backend
cd backend && npm run dev

# Terminal 2 - Worker
cd worker && npm run dev

# Terminal 3 - Deploy Server
cd deploy-server && npm start

# Terminal 4 - iOS (Xcode)
open ios/VibeCoder.xcodeproj
# Build & run in Xcode
```

### API Endpoints

**Projects:**
```
POST   /api/projects/generate      # SSE: AI generates project
POST   /api/projects/save          # Save project to database
GET    /api/projects/browse        # Browse community (cached)
GET    /api/projects/suggestions   # Random project ideas
GET    /api/projects/my            # User's projects
GET    /api/projects/:id           # Get project with bundle
POST   /api/projects/:id/tweak     # SSE: Apply refinement
POST   /api/projects/:id/fork      # Fork project (10 coins)
GET    /api/projects/:id/versions  # Git version history
DELETE /api/projects/:id           # Delete project
```

**Coins:**
```
GET    /api/coins/balance          # Get coin balance
GET    /api/coins/store            # Coin pack pricing
POST   /api/coins/purchase         # Record IAP purchase
POST   /api/coins/spend            # Spend coins
GET    /api/coins/earnings         # Creator earnings
GET    /api/coins/transactions     # Transaction history
```

**Deploy:**
```
POST   /api/deploy/:projectId/deploy    # Deploy to subdomain
DELETE /api/deploy/:projectId/deploy    # Remove deployment
GET    /api/deploy/:projectId/deploy    # Get deployment status
```

---

## 🎨 Tech Stack

### Backend
- **Express.js** - API server
- **Supabase** - PostgreSQL database
- **Firebase** - Authentication
- **Stripe** - Payments + Creator payouts
- **Node.js** - Runtime

### Worker
- **Claude Code CLI** - AI code generation
- **Node.js** - Worker orchestration
- **GitHub API** - Version control

### iOS
- **SwiftUI** - UI framework
- **Runestone** - Code editor with syntax highlighting
- **WKWebView** - Live app preview
- **StoreKit 2** - In-app purchases
- **Firebase Auth** - Apple/Google sign-in
- **Compression** - ZIP handling

---

## 📋 Implementation Status

See [STATUS.md](./STATUS.md) for detailed progress tracking.

**Current Status:** Foundation complete (~60% backend, ~10% iOS)

---

## 🤝 Contributing

This is a private project. For questions or collaboration inquiries, contact the maintainer.

---

## 📄 License

Proprietary - All rights reserved.

---

## 🙏 Acknowledgments

Architecture and monetization strategy adapted from the battle-tested [riddle-verse](https://github.com/Kreative-Koala-LLC) game builder platform.

---

**Built with ❤️ using Claude Code**
