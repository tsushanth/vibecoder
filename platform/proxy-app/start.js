// Wires config + Postgres stores + limiters + HTTP handler into a running server. Used by index.js and by tests.
import http from 'node:http';
import dns from 'node:dns/promises';
import pg from 'pg';
import { createHandler } from './server.js';
import { createPgStores } from '../store/pg.js';
import { createLimiter } from '../vibe-proxy/limits.js';
import { createMakerBudget, createPlatformAiAlerts } from '../vibe-proxy/makerBudget.js';
import { createOwnerStore, createWarningStore } from '../store/owners.js';
import { createReporter, createErrorReporter } from './report.js';
import { createMeter } from '../vibe-proxy/meter.js';
import { createUsage, createLimitsResolver, defaultLimits } from '../vibe-proxy/usage.js';
import { createUsageAdmin } from '../vibe-proxy/usage-admin.js';
import { createAuthStore } from '../auth/pgStore.js';
import { createAuthService } from '../auth/service.js';
import { createResendMailer } from '../auth/mailer.js';
import { createGoogleAuth } from '../auth/google.js';
import { createMakerStore } from '../auth/maker.js';
import { createStorageStore } from '../storage/pgStore.js';
import { createStorageService } from '../storage/service.js';
import { createNotifyStore } from '../notify/pgStore.js';
import { createNotifyService } from '../notify/service.js';
import { createNotifyHttp } from '../notify/http.js';
import { createVerifyStore } from '../verify/pgStore.js';
import { createVerifyService } from '../verify/service.js';
import { createVerifyHttp } from '../verify/http.js';
import { createVerifyAdmin } from '../verify/admin.js';
import { createProviders } from '../verify/providers.js';
import { createCrawler } from '../verify/crawler.js';
import { createPinnedFetch } from '../verify/pinnedFetch.js';
import { createSpendGuard } from '../verify/spend.js';
import { createDataExecutor } from '../data/executor.js';
import { createDataAdmin } from '../data/adminData.js';
import { INBOX_SIGNIN_NOTICE, hasInboxTable } from '../data/inboxNotice.js';
import { createAppPurger } from '../store/purge.js';
import { createJobsStore } from '../jobs/store.js';
import { createJobsAdmin } from '../jobs/admin.js';
import { createActionRunner } from '../jobs/actions.js';
import { runDueJobs, createGate } from '../jobs/runner.js';
import { startScheduler } from '../jobs/scheduler.js';
import { createPayService } from '../pay/service.js';
import { createPayHttp } from '../pay/http.js';
import { createOrderStore } from '../pay/orderStore.js';
import { createConnectStore, createConnectWebhook } from '../pay/connect.js';

async function dnsResolve(host) {
    const [a, b] = await Promise.allSettled([dns.resolve4(host), dns.resolve6(host)]);
    return [...(a.status === 'fulfilled' ? a.value : []), ...(b.status === 'fulfilled' ? b.value : [])];
}

/** The pool is deliberately small: the shared database allows few connections. Connections open lazily. */
export function makePool(config) {
    return new pg.Pool({ connectionString: config.secrets.databaseUrl, max: config.dbPoolMax, connectionTimeoutMillis: 5000, idleTimeoutMillis: 30_000 });
}

export async function startServer(config, { pool: injected, listenPort, jobsTickMs = config.jobsTickMs, resolve = dnsResolve, fetchImpl: fetchImplOption, log = (l) => console.log(l), errorReport = createErrorReporter() } = {}) {
    const fetchImpl = fetchImplOption ?? globalThis.fetch;
    const injectedFetch = Boolean(fetchImplOption);
    const pool = injected || makePool(config);
    const ownsPool = !injected;
    const fail = async (msg) => { if (ownsPool) await pool.end().catch(() => {}); throw new Error(msg); };
    let present;
    try { present = (await pool.query("select to_regclass('platform.apps') as t")).rows[0].t; } catch { return fail('cannot reach the database (check DATABASE_URL)'); }
    if (!present) return fail('the platform schema is missing: run the migration first (node store/migrate.js)');

    const stores = createPgStores({ pool, masterKey: config.secrets.masterKey });
    const l = config.limits;
    // Per-app usage rollup and limits. Defaults come from the config; platform.app_limits overrides them per app (admin API only).
    const usage = createUsage({ sink: stores.usageDailySink, flushMs: config.usageFlushMs });
    const limitDefaults = { ...defaultLimits(), dailyCalls: l.dailyCalls, dailySpendMicros: l.dailySpendMicros, emailsPerDay: config.notify.limits.perAppPerDay };
    const limitsResolver = createLimitsResolver({ defaults: limitDefaults, load: (appId) => stores.limitsStore.get(appId) });
    const limitsFor = (appId) => limitsResolver.limitsFor(appId);
    const limiter = createLimiter({ store: stores.limiterStore, limitsFor, perIpPerMin: l.perIpPerMin, perAppPerMin: l.perAppPerMin, dailyCalls: l.dailyCalls, dailySpendMicros: l.dailySpendMicros });
    const globalAiLimiter = createLimiter({ store: stores.limiterStore, perIpPerMin: 1e9, perAppPerMin: 1e9, dailyCalls: 1e9, dailySpendMicros: config.platformAiDailyMicros });
    // Per-maker AI budget across all their apps, and alerts as the platform backstop fills (vibe-proxy/makerBudget.js).
    const report = createReporter();
    const ownerStore = createOwnerStore({ pool });
    const warningStore = createWarningStore({ pool });
    const makerBudget = createMakerBudget({
        store: stores.limiterStore, owners: ownerStore, budgets: config.makerAi.dailyMicros, warnAt: config.makerAi.warnPct / 100, enabled: config.makerAi.enabled, log,
        onWarn: (w) => warningStore.add(w),
    });
    const platformAiAlerts = createPlatformAiAlerts({ store: stores.limiterStore, cap: config.platformAiDailyMicros, thresholds: config.platformAiAlertPcts.map((p) => p / 100), report, log });
    // Sign-in is only offered when a mail sender is configured; without one the auth routes answer 503.
    const mailer = config.secrets.resendKey ? createResendMailer({ apiKey: config.secrets.resendKey, from: config.authMailFrom, fetchImpl }) : undefined;
    const makerStore = config.makerEnabled ? createMakerStore({ pool }) : null; // the app maker's role (MAKER_ROLE_ENABLED)
    const authService = mailer ? createAuthService({
        store: createAuthStore({ pool }), limiterStore: stores.limiterStore, masterKey: config.secrets.masterKey,
        mailer, limitsFor, codes: config.authCodeEnabled, makerFor: makerStore ? (appId) => makerStore.get(appId) : undefined,
        noticeFor: config.inboxEnabled ? async (appId) => (hasInboxTable((await dataExecutor.peekSpec(appId)).spec) ? INBOX_SIGNIN_NOTICE : null) : undefined,
        linkFor: async (appId, token) => { const app = await stores.appStore.get(appId); return `https://${app?.domains?.[0] || `${appId}.${config.baseDomain}`}/?vibe_login=${token}`; },
    }) : undefined;
    // End-user notifications share the sender and are on only when it is configured. sendToUser is the in-process entry for scheduled jobs.
    const notifyService = mailer ? createNotifyService({ store: createNotifyStore({ pool }), limiterStore: stores.limiterStore, mailer, appStore: stores.appStore, masterKey: config.secrets.masterKey, baseUrl: config.notify.baseUrl, limits: config.notify.limits, limitsFor }) : undefined;
    const r2 = config.secrets.r2;
    const storageService = r2 ? createStorageService({
        store: createStorageStore({ pool }), fetchImpl, limitsFor,
        r2: { host: `${r2.accountId}.r2.cloudflarestorage.com`, bucket: r2.bucket, accessKeyId: r2.accessKeyId, secretAccessKey: r2.secretAccessKey },
    }) : undefined;
    // The proxy meter keeps its per-call event log and also feeds the daily rollup (connector calls and AI as 'api' and 'ai').
    const meter = createMeter({ sink: async (e) => {
        await Promise.allSettled([stores.usageSink(e), usage.record({ appId: e.appId, kind: e.connector === 'ai' || e.connector === 'vision' ? 'ai' : 'api', status: e.status, bytes: e.responseBytes, ms: e.ms })]);
    } });
    const dataExecutor = createDataExecutor({ pool }); // same pool: each statement runs inside a transaction that switches into the app's own role
    const jobsStore = createJobsStore({ pool });
    let scheduler = null;
    if (config.jobsEnabled) {
        // Jobs reuse the proxy's limiter, meter, secrets and SSRF-guarded fetch, and write rows through the data executor (app role).
        const executor = dataExecutor;
        const runAction = createActionRunner({ appStore: stores.appStore, secretStore: stores.secretStore, limiter, meter, fetchImpl, resolve, runQuery: (appId, q) => executor.run(appId, q), getSpec: (appId) => jobsStore.getSpec(appId) });
        const gate = createGate(3);
        scheduler = startScheduler({
            tickMs: jobsTickMs, tick: () => runDueJobs({ pool, runAction, gate, limitsFor, onRun: (r) => usage.record({ appId: r.appId, kind: 'job', ok: r.skipped ? true : r.ok, ms: r.ms }) }),
            onError: (e) => { log(JSON.stringify({ ts: new Date().toISOString(), event: 'jobs_tick_error', code: String(e?.code || e?.name || 'error').slice(0, 40) })); errorReport.process('jobs tick', e, 'cron jobs_tick'); },
        });
    }
    // vibe.verify: off unless VERIFY_ENABLED is "true". The provider adapters exist only when their key is set; without a key the
    // routes answer {verdict:"unknown", reason:"unavailable"}. Spend is booked in report mode first (see verify/spend.js).
    let verifyService; let verifyStore; let verifyPurgeTimer = null;
    if (config.verify.enabled) {
        for (const w of config.verify.warnings) log(JSON.stringify({ ts: new Date().toISOString(), event: 'verify_config_warning', setting: w }));
        const providers = createProviders({ secrets: config.verify.secrets, fetchImpl, baseUrls: config.verify.providerUrls });
        verifyStore = createVerifyStore({ pool });
        verifyService = createVerifyService({
            getConfig: () => config.verify, verifier: providers.verifier, searcher: providers.searcher,
            // websites are fetched through the pinned fetch (connects to the address that was checked); tests that inject a fake fetch keep it
            crawler: createCrawler({ fetchImpl: injectedFetch ? fetchImpl : createPinnedFetch({ resolve }), resolve, timeoutMs: config.verify.fetchTimeoutMs, userAgent: `VibeBuildVerify/1.0 (+${config.verify.botInfoUrl})` }), resolve, store: verifyStore, limiterStore: stores.limiterStore, appStore: stores.appStore, masterKey: config.secrets.masterKey,
            spend: createSpendGuard({ getConfig: () => config.verify, limiterStore: stores.limiterStore, log: (m) => log(m) }), log: (m) => log(m),
        });
        // retention: address hashes leave the ledger after 90 days and project suppressions expire after 180 (at start, then daily)
        const purgeVerify = () => verifyStore.purge({ today: new Date().toISOString().slice(0, 10) }).catch(() => {});
        purgeVerify(); verifyPurgeTimer = setInterval(purgeVerify, 86_400_000); verifyPurgeTimer.unref();
    }
    // Stripe Connect: the connection table is always readable by the admin API (the backend writes it before the switch is on in the
    // proxy), but checkout uses it and the platform webhook answers only while stripeConnect.enabled.
    const connectStore = createConnectStore({ pool });
    const orderStore = createOrderStore({ pool });
    const sc = config.stripeConnect || { enabled: false, feeBps: 0 };
    const payService = createPayService({ secretStore: stores.secretStore, limiter, limiterStore: stores.limiterStore, orderStore, auth: authService, fetchImpl, baseDomain: config.baseDomain,
        connect: sc.enabled ? { enabled: true, platformKey: config.secrets.stripeKey, feeBps: sc.feeBps, store: connectStore } : null, limits: { stateCacheMs: config.payStateCacheMs ?? 30_000 } });
    const connectWebhook = sc.enabled ? createConnectWebhook({ webhookSecret: config.secrets.connectWebhookSecret, connectStore, orderStore, limiterStore: stores.limiterStore, log }) : undefined;
    const copySecrets = async (from, to, opts) => { const n = await stores.copySecrets(from, to, opts); await connectStore.copy(from, to, opts); return n; };
    // The maker's dashboard names the person behind a row of an `inbox` table, and can remove everything one person has in the app.
    const peopleStorage = createStorageStore({ pool });
    const people = {
        async emailsFor(appId, ids) { return new Map((await pool.query('select id, email from platform.end_users where app_id = $1 and id = any($2::uuid[])', [appId, ids])).rows.map((r) => [r.id, r.email])); },
        async erase(appId, userId) {
            let files = 0;
            if (storageService) { const out = await storageService.removeAll({ appId, userId }); files = out.files; if (!out.ok) return { ok: false, code: 'files_not_removed' }; }
            else if ((await peopleStorage.keys({ appId, userId, limit: 1 })).length) return { ok: false, code: 'storage_unavailable' };
            await pool.query('delete from platform.end_users where app_id = $1 and id = $2', [appId, userId]); // their sessions, file records and opt-outs go with it
            return { ok: true, files };
        },
    };
    const purgeApp = createAppPurger({ stores, executor: dataExecutor, storageService, storageStore: createStorageStore({ pool }) });
    // Google sign-in hands its result to the magic-link consume path, so it is on only when sign-in itself is (a mail sender is set).
    const googleOn = config.googleAuthEnabled && !!authService && !!config.secrets.google;
    const googleAuth = createGoogleAuth({ enabled: googleOn, clientId: config.secrets.google?.clientId, clientSecret: config.secrets.google?.clientSecret, masterKey: config.secrets.masterKey, appStore: stores.appStore, authStore: googleOn ? createAuthStore({ pool }) : null, limiterStore: stores.limiterStore, baseDomain: config.baseDomain, fetchImpl });
    const handler = createHandler({
        googleAuth, errorReport,
        inboxEnabled: config.inboxEnabled, guestEnabled: config.guestEnabled, submitEnabled: config.submitEnabled, submitSettings: config.submit, makerStore, masterKey: config.secrets.masterKey, purgeApp, dataAdmin: createDataAdmin({ appStore: stores.appStore, executor: dataExecutor, people }),
        jobsAdmin: createJobsAdmin({ store: jobsStore, appStore: stores.appStore }),
        dataExecutor, usage, limitsFor,
        usageAdmin: createUsageAdmin({ appStore: stores.appStore, usageStore: stores, limitsStore: stores.limitsStore, limitsResolver, defaults: limitDefaults, executor: dataExecutor, storageStore: createStorageStore({ pool }), limiterStore: stores.limiterStore }),
        verifyAdmin: verifyService ? createVerifyAdmin({ svc: verifyService, store: verifyStore, appStore: stores.appStore }) : undefined,
        verifyHttp: verifyService ? createVerifyHttp({ svc: verifyService, auth: authService, appStore: stores.appStore, limiter, baseDomain: config.baseDomain }) : undefined,
        storageService, authService, notifyHttp: createNotifyHttp({ svc: notifyService, auth: authService, appStore: stores.appStore, limiter, baseDomain: config.baseDomain }), payHttp: createPayHttp({ service: payService, appStore: stores.appStore, baseDomain: config.baseDomain }),
        appStore: stores.appStore, secretStore: stores.secretStore, limiter, globalAiLimiter, makerBudget, platformAiAlerts, ownerStore, warningStore,
        meter, fetchImpl, resolve, maxInflight: config.maxInflight,
        vision: config.vision ? { enabled: config.vision.enabled, onlyApps: config.vision.onlyApps, apiKey: config.secrets.visionKey ?? null, directKey: config.secrets.openAiDirectKey ?? null, config: { dailyMicros: config.vision.dailyMicros, perUserPerDay: config.vision.perUserPerDay, perAppPerDay: config.vision.perAppPerDay } } : null,
        openRouterKey: config.secrets.openRouterKey, openAiDirectKey: config.secrets.openAiDirectKey ?? null, log, baseDomain: config.baseDomain,
        adminToken: config.secrets.adminToken, upsertApp: stores.upsertApp, ensureApp: stores.ensureApp, setEnabled: stores.setEnabled, setDomains: stores.setDomains, setManifest: stores.setManifest, copySecrets, connectStore, connectWebhook, limiterStore: stores.limiterStore,
    });
    // usage_daily keeps 90 days; older rows are purged at start and then daily
    const purge = () => stores.purgeUsageDaily(new Date(Date.now() - 90 * 86_400_000).toISOString().slice(0, 10)).catch(() => {});
    purge();
    const purgeTimer = setInterval(purge, 86_400_000); purgeTimer.unref();
    const server = http.createServer(handler);
    try { await new Promise((ok, bad) => { server.once('error', bad); server.listen(listenPort ?? config.port, '0.0.0.0', ok); }); } catch (e) { clearInterval(purgeTimer); clearInterval(verifyPurgeTimer); await usage.close(); await scheduler?.stop(); throw e; }
    return {
        server, port: server.address().port, stores, pool, usage, notify: notifyService, scheduler,
        async close() { clearInterval(purgeTimer); clearInterval(verifyPurgeTimer); await scheduler?.stop(); await new Promise((r) => server.close(r)); server.closeAllConnections?.(); await usage.close(); if (ownsPool) await pool.end().catch(() => {}); },
    };
}
