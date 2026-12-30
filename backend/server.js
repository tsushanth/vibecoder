// Load environment variables FIRST before any other imports
import dotenv from 'dotenv';
dotenv.config();

import express from 'express';
import cors from 'cors';
import subscriptionsRoutes from './routes/subscriptions.routes.js';
import revenuecatWebhookRoutes from './routes/revenuecat.routes.js';
import projectsRoutes, { answerStaleQuestions } from './routes/projects.routes.js';
import generateAuthRoutes from './routes/generateAuth.routes.js';
import authRoutes from './routes/auth.routes.js';
import eventsRoutes from './routes/events.routes.js';
import suggestionsRoutes from './routes/suggestions.routes.js';
import deployRoutes from './routes/deploy.routes.js';
import domainsRoutes from './routes/domains.routes.js';
import codeAccessRoutes from './routes/codeAccess.routes.js';
import slidesRoutes from './routes/slides.routes.js';
import quickEditRoutes from './routes/quickEdit.routes.js';
import dataDashRoutes from './routes/dataDash.routes.js';
import telegramRoutes from './routes/telegram.routes.js';
import { selectSlackRouter, selectGchatRouter } from './routes/chatapps.routes.js';
import { reportCrash } from './lib/failureReporter.js';
import { flushLlmUsage } from './lib/llmUsageInstance.js';
import { drainServer, drainMsFrom } from './lib/gracefulShutdown.js';
import githubRoutes from './routes/github.routes.js';
import { reconcileDomains } from './services/domainService.js';
import appdataRoutes from './routes/appdata.routes.js';
import { createSecretsRouter } from './routes/secrets.routes.js';
import { createUsageRouter } from './routes/usage.routes.js';
import { createSecurityCheckRouter, createBuildLimitsRouter } from './routes/securityCheck.routes.js';
import { createOpenQuestionsRouter } from './routes/openQuestions.routes.js';
import { createDataRouter } from './routes/data.routes.js';
import { createSchemaPlanRouter } from './routes/schemaPlan.routes.js';
import { createBillingPortalRouter } from './routes/billingPortal.routes.js';
import { createThumbnailRouter } from './routes/thumbnail.routes.js';
import visitsRoutes from './routes/visits.routes.js';
import reportsRoutes from './routes/reports.routes.js';
import { createApkUsageRouter } from './routes/apkUsage.routes.js';
import { createAppAnalyticsRouter } from './routes/appAnalytics.routes.js';
import { createAutopilotRouter, createAutopilotAdminRouter, createAutopilotCreditsRouter } from './routes/autopilot.routes.js';
import { autopilot, autopilotStore } from './lib/autopilotInstance.js';
import { startAutopilotSweep } from './lib/autopilot.js';
import { createOffersRouter } from './routes/offers.routes.js';
import { winbackOffer } from './lib/winbackOfferInstance.js';
import { createActivityRecorder } from './lib/activity.js';
import Stripe from 'stripe';
import { createProxyAdmin } from './services/proxyAdmin.js';
import { createStripeConnect, connectEnabled } from './services/stripeConnect.js';
import { createStripeConnectRouter, createStripeConnectReturnRouter } from './routes/stripeConnect.routes.js';
import { supabase, supabaseAdmin } from './config/database.js';
import { linkDeliveryEnabled, startExportSweep } from './lib/apkExport.js';
import { startRepoDeletionSweep } from './lib/repoDeletionQueue.js';
import { startTierSweep } from './services/tierSync.js';
import { getSubscriptionStatus } from './services/subscriptionService.js';
import { errorHandler } from './middleware/errorHandler.js';
import { personalFailures } from './lib/personalFailures.js';
import { serverErrorReport } from './middleware/serverErrorReport.js';
import { userRowMiddleware } from './lib/ensureUserRow.js';
import { buildInvariants } from './lib/buildInvariantsInstance.js';
import { startInvariantSweep } from './lib/buildInvariants.js';
import { buildFailureRate } from './lib/buildFailureRateInstance.js';
import { startFailureRateSweep } from './lib/buildFailureRate.js';
import { createTweakReminder, startTweakReminderSweep } from './lib/tweakReminder.js';
import { startNextStepNotifySweep } from './lib/nextStepNotifySweep.js';
import { askEnabled, bestDefaultEnabled, createAskSweep } from './lib/askFlow.js';
import { appEvents } from './lib/appEventsInstance.js';
import { sendPushToUser } from './services/pushService.js';
import { startMakerAiNotices } from './services/makerAiNotices.js';
import { WORKER_URL, WORKER_SECRET } from './config/constants.js';
import { useSupabaseForSpend, costGuard } from './lib/costGuard.js';
import { createRcEntitlementAudit } from './lib/rcEntitlementAudit.js';
import { fetchEntitlementFromRevenueCat } from './services/revenueCat.js';
import { reportFailure as reportBillingFailure } from './lib/failureReporter.js';

// The global daily spend budget is booked in the database (migration 20261128000200); there is no in-memory fallback outside tests.
useSupabaseForSpend(supabase);

const app = express();
app.set('trust proxy', 1);
// First, so every route below (including the early-mounted ones) is covered: any 5xx nobody reported becomes one backend_error.
app.use(serverErrorReport());
// Mounted BEFORE global cors(): appdata does its own per-app CORS (generated-app origins).
app.use('/api/appdata', appdataRoutes);
// One app_open usage event per signed-in person per day (lib/activity.js). Never delays a request. Before the early routers so all count.
app.use(createActivityRecorder().middleware);
// Key entry for generated apps. Mounted BEFORE the global json parser (50 MB) so its own 8 KB limit applies, and with its own CORS
// (the VibeBuild web origins only). Identity is the verified Supabase token, never a client-supplied userId. Returns 503 until
// PROXY_ADMIN_URL (https) and PROXY_ADMIN_TOKEN (32+ characters) are set.
const WEB_ORIGINS = ['https://vibebuild.cc', 'https://www.vibebuild.cc', 'https://vibebuild-web.fly.dev', 'http://localhost:3000'];
const proxyAdmin = createProxyAdmin({ baseUrl: process.env.PROXY_ADMIN_URL, token: process.env.PROXY_ADMIN_TOKEN });
// Stripe Connect for creators' apps: off unless STRIPE_CONNECT_ENABLED=true (docs/STRIPE_CONNECT.md). Uses the platform STRIPE_SECRET_KEY.
const stripeConnect = connectEnabled() && proxyAdmin.configured ? createStripeConnect({
    stripe: new Stripe(process.env.STRIPE_SECRET_KEY), proxyAdmin, livemode: /^(sk|rk)_live_/.test(process.env.STRIPE_SECRET_KEY), clientId: process.env.STRIPE_CONNECT_CLIENT_ID || null,
}) : null;
app.use('/api/projects/:id/secrets', cors({ origin: WEB_ORIGINS }), createSecretsRouter({ proxyAdmin, stripeConnect }));
app.use('/api/projects/:id/stripe-connect', cors({ origin: WEB_ORIGINS }), createStripeConnectRouter({ connect: stripeConnect, enabled: !!stripeConnect }));
app.use('/api/stripe-connect/return', createStripeConnectReturnRouter());
app.use('/api/projects/:id/usage', cors({ origin: WEB_ORIGINS }), createUsageRouter({ proxyAdmin }));
// Pre-publish security findings of an app (creator only) and the signed-in creator's builds left today (contract vb610).
app.use('/api/projects/:id/security-check', cors({ origin: WEB_ORIGINS }), createSecurityCheckRouter());
app.use('/api/me/build-limits', cors({ origin: WEB_ORIGINS }), createBuildLimitsRouter());
// Questions that don't stop the build: the open questions of a new app and keeping a default (creator only; off unless OPEN_QUESTIONS_ENABLED).
app.use('/api/projects/:id/open-questions', cors({ origin: WEB_ORIGINS }), createOpenQuestionsRouter());
// What a published app collected, for its maker (off until DATA_VIEW=on): token-authenticated, creator only, its own CORS.
app.use('/api/projects/:id/data', cors({ origin: WEB_ORIGINS, exposedHeaders: ['Content-Disposition', 'X-Export-Rows', 'X-Export-Truncated'] }), createDataRouter({ proxyAdmin }));
app.use('/api/projects/:id/schema', cors({ origin: WEB_ORIGINS }), createSchemaPlanRouter({ proxyAdmin }));
// Visitor analytics of a published app (page views, unique and returning visitors, sign-ups, top events), creator only.
app.use('/api/projects/:id/analytics', cors({ origin: WEB_ORIGINS }), createAppAnalyticsRouter());
// Autopilot (docs/AUTOPILOT.md): creator card (token only, its own CORS) and the owner's log (worker key). Off unless AUTOPILOT_ENABLED is set.
app.use('/api/projects/:id/autopilot', cors({ origin: WEB_ORIGINS }), createAutopilotRouter({ autopilot }));
app.use('/api/me/autopilot-credits', cors({ origin: WEB_ORIGINS }), createAutopilotCreditsRouter({ autopilot }));
app.use('/api/admin/autopilot', createAutopilotAdminRouter({ autopilot, store: autopilotStore }));
// Win-back offer for Autopilot's Pro (lib/winbackOffer.js): eligible only once the Autopilot Pro gate is on.
app.use('/api/offers', cors({ origin: WEB_ORIGINS }), createOffersRouter({ winback: winbackOffer }));
// Exported Android apps: anonymous first/daily open pings and counted APK download links (lib/apkUsage.js). No CORS: the app's
// no-cors ping never reads the answer, and the download link is opened by the browser.
app.use('/api/apk', createApkUsageRouter());
// App thumbnails over https (the stored URL is the plain-http screenshot service). Public images: no auth, no CORS needed for <img>.
app.use('/api/projects/:id/thumbnail', createThumbnailRouter());
// Stripe customer portal (cancel, card, invoices) for the caller's own web subscription. Token-authenticated, its own CORS, no body.
const portalStripe = process.env.STRIPE_SECRET_KEY ? new Stripe(process.env.STRIPE_SECRET_KEY) : null;
app.use('/api/subscriptions/portal', cors({ origin: WEB_ORIGINS }), createBillingPortalRouter({ stripe: portalStripe, configurationId: process.env.STRIPE_PORTAL_CONFIGURATION_ID, returnUrl: `${process.env.WEB_APP_URL || 'https://vibebuild.cc'}/settings` }));
app.locals.proxyAdmin = proxyAdmin;
// Keep each published app's usage caps in step with its creator's plan (also handles expiries and downgrades). TIER_SWEEP_MS=0 turns it off.
if (process.env.NODE_ENV !== 'test') app.locals.tierSweep = startTierSweep({ supabase, proxyAdmin, getStatus: getSubscriptionStatus, intervalMs: Number(process.env.TIER_SWEEP_MS ?? 15 * 60_000) }); // used by the deploy routes to register deployed apps with the proxy
// The "80% of today's AI budget" notice to makers, queued by the proxy (services/makerAiNotices.js); off with MAKER_AI_NOTICES_ENABLED=false.
if (process.env.NODE_ENV !== 'test') startMakerAiNotices({ proxyAdmin, send: sendPushToUser });
app.use(cors({
    origin: [
        'https://vibebuild.cc',
        'https://www.vibebuild.cc',
        'https://vibebuild-web.fly.dev',
        'https://vibebuild-web.fly.dev',
        'http://localhost:3000',
    ],
    credentials: true,
}));
// Skip JSON parsing for Stripe webhook (needs raw body for signature verification)
app.use((req, res, next) => {
    // Slack signs the raw body: Bolt (routes/chatapps.routes.js) reads and verifies it itself.
    if (req.originalUrl === '/api/subscriptions/stripe-webhook' || req.originalUrl.startsWith('/api/slack/')) {
        next();
    } else {
        express.json({ limit: '50mb' })(req, res, next);
    }
});

// A signed-in write request creates the account's missing users row before the route needs it (every build references it).
app.use(userRowMiddleware());
// Refusals (4xx) of a signed-in person's own action, and the success after them.
app.use(personalFailures.express());

// Health
app.get('/api/health', (req, res) => {
    res.json({ healthy: true, uptime: process.uptime(), timestamp: new Date().toISOString() });
});

// Deep health: can a build actually run? Checks the build worker and, through it, that the Claude broker has a usable
// login. /api/health only proves this API is up, which stayed green through a multi-day outage where every build failed.
// Probed every few minutes by the failure reporter, which emails when this stays non-200.
app.get('/api/health/deep', async (req, res) => {
    const fail = (reason, extra = {}) => res.status(503).json({ ready: false, reason, ...extra });
    let r;
    try {
        r = await fetch(`${WORKER_URL}/ready`, { headers: { 'x-worker-secret': WORKER_SECRET }, signal: AbortSignal.timeout(10000) });
    } catch {
        return fail('build worker unreachable');
    }
    let body = null;
    try { body = await r.json(); } catch { /* non-JSON body */ }
    if (r.ok && body?.ready) return res.json({ ready: true, mode: body.mode });
    return fail(body?.reason || `build worker returned ${r.status}`, { status: r.status });
});

// System status — mobile apps poll this to show maintenance banners
app.get('/api/status', async (req, res) => {
    try {
        const workerRes = await fetch(`${WORKER_URL}/health`, {
            signal: AbortSignal.timeout(5000)
        }).catch(() => null);

        let workerData = null;
        if (workerRes?.ok) workerData = await workerRes.json().catch(() => null);

        const quotaExhausted = workerData?.quotaExhausted ?? false;
        const activeBuildCount = workerData?.activeBuildCount ?? 0;

        if (quotaExhausted) {
            return res.json({
                operational: false,
                message: "We're at capacity right now. Your builds will be available soon — check back in a few hours!",
                estimatedReady: null
            });
        }

        res.json({ operational: true, message: null, activeBuildCount });
    } catch {
        res.json({ operational: true, message: null });
    }
});

// Routes
app.use('/api/auth', authRoutes);
app.use('/api/events', eventsRoutes);
app.use('/api/suggestions', suggestionsRoutes);
app.use('/api/visits', visitsRoutes);
app.use('/api/reports', reportsRoutes); // reports of AI-made content (signed in or not, rate limited)
app.use('/api/generate-auth', generateAuthRoutes);
app.use('/api/projects', quickEditRoutes); // point-and-click edits without AI; steps aside unless QUICK_EDIT_ENABLED=true
app.use('/api/projects', slidesRoutes); // slides exports; every route steps aside unless SLIDES_MODE_ENABLED=true
app.use('/api/projects', dataDashRoutes); // dashboard info and data refresh; every route steps aside unless DATA_DASH_ENABLED=true
app.use('/api/projects', projectsRoutes);
app.use('/api/projects', codeAccessRoutes); // code view and ZIP download; each route steps aside unless its switch is on
app.use('/api/subscriptions', subscriptionsRoutes);
app.use('/api/webhooks/revenuecat', revenuecatWebhookRoutes);
app.use('/api/deploy', deployRoutes);
app.use('/api/domains', domainsRoutes);
app.use('/api/telegram', telegramRoutes);
// Slack and Google Chat apps: off unless SLACK_ENABLED / GCHAT_ENABLED is "true" (docs/SLACK_GCHAT.md). They redeem the Telegram link codes.
app.use('/api/slack', await selectSlackRouter(process.env, { link: telegramRoutes.link || null }));
app.use('/api/gchat', await selectGchatRouter(process.env, { link: telegramRoutes.link || null }));
app.use('/api/github', githubRoutes);

// Error handler
app.use(errorHandler);

const PORT = process.env.PORT || 8080;
// Process-level failures: log, report (awaited so the email goes out), then exit like Node's default.
for (const evt of ['uncaughtException', 'unhandledRejection']) {
    process.on(evt, (err) => {
        console.error(evt, err);
        reportCrash(evt, err).finally(() => process.exit(1));
    });
}

const server = app.listen(PORT, () => {
    console.log(`VibeCoder backend running on http://localhost:${PORT}`);
});

// Graceful shutdown (lib/gracefulShutdown.js): stop taking connections, let requests in flight finish (capped by
// SHUTDOWN_DRAIN_MS, default 170 s, under fly.toml kill_timeout), flush pending Claude-spend rows (capped at 2.5 s), then
// re-raise the signal with the default handler restored so the exit status is what it was before.
for (const sig of ['SIGTERM', 'SIGINT']) {
    process.once(sig, () => {
        drainServer(server, { drainMs: drainMsFrom(), flush: () => flushLlmUsage(2500) }).finally(() => process.kill(process.pid, sig));
    });
}

// Custom domains still waiting for DNS or a certificate are re-checked on a patient schedule (and dead attempts released); does nothing unless CUSTOM_DOMAINS_V2 is on.
if (process.env.NODE_ENV !== 'test') { const t = setInterval(() => { void reconcileDomains().catch(() => {}); }, 60_000); t.unref?.(); }

// Failure-rate signal on its own clock too: the cleanup cron is an external scheduler and may not be firing. FAILURE_RATE_SWEEP_MS=0 turns it off.
if (process.env.NODE_ENV !== 'test' && Number(process.env.FAILURE_RATE_SWEEP_MS ?? 30 * 60_000) > 0) startFailureRateSweep(buildFailureRate, Number(process.env.FAILURE_RATE_SWEEP_MS ?? 30 * 60_000));

// Bookings of builds that never produced anything are given back on the API's own clock too (the cleanup route does it as well).
if (process.env.NODE_ENV !== 'test') { const t = setInterval(() => { void costGuard.sweepHolds(); void costGuard.checkMonthBudget(); }, 10 * 60_000); t.unref?.(); }
// Once a day: anyone RevenueCat says is entitled but whose row gives no paid access (lib/rcEntitlementAudit.js). Report only.
if (process.env.NODE_ENV !== 'test' && process.env.REVENUECAT_SECRET_API_KEY) {
    const rcAudit = createRcEntitlementAudit({
        listCandidates: async (since) => {
            const { data, error } = await supabase.from('vibebuild_billing_events').select('subject').eq('source', 'revenuecat').not('subject', 'is', null).gte('event_created', since).limit(5000);
            if (error) throw error;
            return (data || []).map((r) => r.subject);
        },
        fetchEntitlement: (id) => fetchEntitlementFromRevenueCat(id),
        readRow: async (id) => { const { data, error } = await supabase.from('user_subscriptions').select('tier,status,expires_at,platform').eq('user_id', id).maybeSingle(); if (error) throw error; return data || null; },
        report: (msg, ctx) => reportBillingFailure('billing:revenuecat_entitled_not_pro', new Error(msg), ctx),
    });
    const run = () => void rcAudit.runOnce().catch((e) => console.error('[billing] RevenueCat entitlement audit failed:', e?.message || e));
    const first = setTimeout(run, 5 * 60_000); first.unref?.();
    const t = setInterval(run, 24 * 60 * 60_000); t.unref?.();
}

// Invariants on the API's own clock (stuck builds, zero ready in 24 h, daily created/ready/failed counters): the external cleanup cron may not be firing. BUILD_INVARIANT_SWEEP_MS=0 turns it off.
if (process.env.NODE_ENV !== 'test' && Number(process.env.BUILD_INVARIANT_SWEEP_MS ?? 10 * 60_000) > 0) startInvariantSweep(buildInvariants, Number(process.env.BUILD_INVARIANT_SWEEP_MS ?? 10 * 60_000));

// One reminder the day after a first ready build (Android push, data only; lib/tweakReminder.js). TWEAK_REMINDER_MODE=off or TWEAK_REMINDER_SWEEP_MS=0 turns it off.
if (process.env.NODE_ENV !== 'test' && Number(process.env.TWEAK_REMINDER_SWEEP_MS ?? 15 * 60_000) > 0) startTweakReminderSweep(createTweakReminder({ client: supabase, send: sendPushToUser }), Number(process.env.TWEAK_REMINDER_SWEEP_MS ?? 15 * 60_000));

// Repos of deleted projects that the build server could not delete are retried until gone (lib/repoDeletionQueue.js). REPO_DELETE_RETRY_SWEEP_MS=0 turns it off.
if (process.env.NODE_ENV !== 'test' && Number(process.env.REPO_DELETE_RETRY_SWEEP_MS ?? 30 * 60_000) > 0) startRepoDeletionSweep(() => ({ db: supabase }), Number(process.env.REPO_DELETE_RETRY_SWEEP_MS ?? 30 * 60_000));

// Stored APK exports are removed an hour after they are made, on the API's own clock too (every export also sweeps). Only while link delivery is on.
if (process.env.NODE_ENV !== 'test' && linkDeliveryEnabled()) startExportSweep(() => app.locals.storage || (supabaseAdmin || supabase).storage);

// Next-step notifications (scripts/next-step-notify.mjs --auto), hourly. Not started unless NEXT_STEPS_NOTIFY_ENABLED is set; real sends only
// when every gate in the script is open (a start time in NEXT_STEPS_NOTIFY_ENABLED holds them until then). See lib/nextStepNotifySweep.js.
if (process.env.NODE_ENV !== 'test') startNextStepNotifySweep();

// Autopilot: expire, measure and propose once an hour (lib/autopilot.js). Not started unless AUTOPILOT_ENABLED is "allowlist" or "true".
if (process.env.NODE_ENV !== 'test') startAutopilotSweep(autopilot);

// Questions asked before a build and left unanswered for a day are counted once (lib/askFlow.js). Only while the feature is on.
if (process.env.NODE_ENV !== 'test' && askEnabled()) { const t = setInterval(createAskSweep({ client: supabase, emit: appEvents.emit }), 30 * 60_000); t.unref?.(); }
// Android questions still open after 30 minutes are settled: the latest built with its first option, older ones closed (routes/projects.routes.js).
// With BEST_DEFAULT_ENABLED the wait is 3 minutes, so the sweep runs every minute (a question then waits 3 to 4 minutes, not 3 to 8).
if (process.env.NODE_ENV !== 'test' && askEnabled()) { const t = setInterval(() => { void answerStaleQuestions(); }, (bestDefaultEnabled() ? 1 : 5) * 60_000); t.unref?.(); }
