// HTTP layer for the vibe-proxy Fly app. All platform logic lives in ../vibe-proxy; this file only does
// routing, CORS, body limits, client IP and logging. Storage, fetch and DNS are injected so it is testable.
import { guardedProxy } from '../vibe-proxy/guarded.js';
import { aiChat } from '../vibe-proxy/ai.js';
import { createVision, VISION_MAX_BODY, VISION_MESSAGE } from '../vibe-proxy/vision.js';
import { resolveManifest } from '../vibe-proxy/builtins.js';
import { validateManifest } from '../vibe-proxy/manifest.js';
import { createAdmin } from './admin.js';
import { handleAuth, AUTH_OPS } from '../auth/routes.js';
import { PAY_ROUTE, MAX_WEBHOOK_BYTES } from '../pay/http.js';
import { CONNECT_WEBHOOK_PATH } from '../pay/connect.js';
import { handleDb } from '../data/routes.js';
import { createSubmitGuard } from '../data/submit.js';
import { kindForRoute } from '../vibe-proxy/usage.js';
import { handleStorage, STORAGE_OPS, MAX_UPLOAD_BYTES } from '../storage/routes.js';
import { randomUUID } from 'node:crypto';
import { ADMIN_PATH } from './admin.js';
import { GOOGLE_CALLBACK_PATH } from '../auth/google.js';

const MAX_BODY = 200_000;
export const ROUTE = new RegExp(`^/([a-z0-9][a-z0-9-]{0,62})/(api|ai/vision|ai|auth/(?:${AUTH_OPS.join('|')})|db|storage/(?:${STORAGE_OPS.join('|')}))$`);
// vibe-proxy.vibebuild.cc is all API, sign-in redirects and callbacks: nothing on it is for search engines.
const BASE_HEADERS = { 'cache-control': 'no-store', 'x-content-type-options': 'nosniff', 'x-robots-tag': 'noindex' };

// Failure reports name the route TEMPLATE, never the raw path (app ids, row ids): `/:app/ai`, `/admin/apps/:app/secrets/:id`.
const STATIC_PATHS = new Set(['/health', GOOGLE_CALLBACK_PATH, CONNECT_WEBHOOK_PATH, '/admin/ai-vision/stats', '/admin/maker-ai/warnings', '/admin/maker-ai/warnings/ack']);
export function routeTemplate(pathname) {
    if (STATIC_PATHS.has(pathname)) return pathname;
    const a = ADMIN_PATH.exec(pathname);
    if (a) return `/admin/apps/:app${a[2] ? `/${a[2]}` : ''}${a[3] ? '/:id' : ''}`;
    if (pathname === '/admin' || pathname.startsWith('/admin/')) return '/admin/(unmatched)';
    const m = /^\/[a-z0-9][a-z0-9-]{0,62}((?:\/[a-z][a-z-]{0,30}){1,3})$/.exec(pathname); // every app route is /<app>/<static words>
    return m ? `/:app${m[1]}` : '(unmatched)';
}
// A request id from Fly's edge when it is well formed, else our own: x-request-id on every 5xx, and in the body of the generic 500.
const requestIdOf = (req) => { const h = req.headers['fly-request-id']; return typeof h === 'string' && /^[A-Za-z0-9-]{8,64}$/.test(h) ? h : randomUUID(); };

function originAllowed(origin, appId, app, baseDomain) {
    let u; try { u = new URL(origin); } catch { return false; }
    return u.protocol === 'https:' && (u.hostname === `${appId}.${baseDomain}` || (app.domains || []).includes(u.hostname));
}

async function readJson(req, max = MAX_BODY) {
    let size = 0; const chunks = [];
    for await (const c of req) {
        size += c.length;
        if (size > 5_000_000) { req.destroy(); break; }
        if (size <= max) chunks.push(c);
    }
    if (size > max) return { error: 413 };
    try { const v = JSON.parse(Buffer.concat(chunks).toString('utf8') || 'null'); return v && typeof v === 'object' && !Array.isArray(v) ? { value: v } : { error: 400 }; } catch { return { error: 400 }; }
}

export async function readRaw(req, max) {
    if (Number(req.headers['content-length']) > max) return { error: 413 };
    let size = 0; const chunks = [];
    for await (const c of req) {
        size += c.length;
        if (size > 4 * max) { req.destroy(); return { error: 413 }; } // a client that lies about its length gets cut off
        if (size <= max) chunks.push(c);
    }
    return size > max ? { error: 413 } : { value: Buffer.concat(chunks) };
}

export function createHandler({ inboxEnabled, guestEnabled, submitEnabled = false, submitSettings = {}, submitGuard: givenSubmitGuard = null, makerStore, masterKey, dataAdmin, purgeApp, dataExecutor, storageService, authService, appStore, secretStore, limiter, globalAiLimiter, makerBudget = null, platformAiAlerts = null, ownerStore = null, warningStore = null, meter, fetchImpl, resolve, openRouterKey, openAiDirectKey = null, log = () => {}, baseDomain, adminToken, upsertApp, ensureApp, setEnabled, setDomains, setManifest, copySecrets, connectStore, connectWebhook, limiterStore, payHttp, notifyHttp, verifyHttp, googleAuth, verifyAdmin, jobsAdmin, usage, usageAdmin, limitsFor, maxInflight = Infinity, vision: visionOptions = null, errorReport = null }) {
    // sends to submit tables are guarded whether or not new ones may be made (SUBMIT_ENABLED): turning it off never opens a table already made
    const submitGuard = givenSubmitGuard || (typeof masterKey === 'string' && masterKey.length >= 32 ? createSubmitGuard({ masterKey, settings: submitSettings, log }) : null);
    const admin = adminToken ? createAdmin({ visionStats: (day) => vision.stats(day), inboxEnabled, guestEnabled, submitEnabled, makerStore, ownerStore, warningStore, masterKey, dataAdmin, purgeApp, token: adminToken, jobsAdmin, usageAdmin, verifyAdmin, appStore, upsertApp, ensureApp, setEnabled, setDomains, setManifest, copySecrets, connectStore, secretStore, limiterStore, baseDomain, dataExecutor }) : null;
    const aiLimiter = {
        async check(a) {
            const r = await limiter.check(a);
            if (!r.ok) return r;
            // the maker's budget across all their apps, then the platform-wide backstop
            if (makerBudget) { const mb = await makerBudget.check({ appId: a.appId }); if (!mb.ok) return mb; }
            const g = await globalAiLimiter.check({ appId: '__platform_ai__', ip: 'platform' });
            return g.ok ? g : { ok: false, reason: g.reason === 'spend_cap' ? 'platform_ai_cap' : g.reason, retryAfterSec: g.retryAfterSec };
        },
        async recordSpend(a) {
            await limiter.recordSpend(a);
            await usage?.record({ appId: a.appId, kind: 'ai', calls: 0, spendMicros: a.micros });
            await makerBudget?.record({ appId: a.appId, micros: a.micros });
            const total = await globalAiLimiter.recordSpend({ appId: '__platform_ai__', micros: a.micros });
            await platformAiAlerts?.(total);
        },
    };
    // vibe.ai.see (vibe-proxy/vision.js): off unless AI_VISION_ENABLED; shares the app's AI limits above
    const vision = createVision({ ...(visionOptions || {}), store: limiterStore, auth: authService, aiLimiter, meter, fetchImpl, log });

    // Admission control: past this many requests being served at once, new ones are refused straight away with 503 + Retry-After
    // instead of queueing for a database connection (the pool queue is otherwise unbounded, so overload turned into minutes of
    // hung requests that kept using connections after their callers gave up). /health and /admin are never refused.
    let inflight = 0;
    // photo questions carry bodies of up to 1.5 MB: at most this many are read or answered at once, so they cannot fill the 256 MB machine
    const MAX_VISION_REQUESTS = 8;
    let visionRequests = 0;
    return async function handler(req, res) {
        const t0 = Date.now();
        let appId = '-', route = '-', headers = { ...BASE_HEADERS }, counted = false;
        let ukind = null, urows = 0, ubytes = 0; // what to meter for this request; set once the route and app are known
        let thrown = null, passthrough = false; // the error a handler threw; whether a 5xx is a connector's own status passed through
        const send = (status, body, extra = {}) => {
            if (status >= 500) {
                // ONE report per 5xx answered here, whatever produced it (a thrown error lands here via the catch below)
                const requestId = requestIdOf(req);
                extra = { ...extra, 'x-request-id': requestId };
                // the generic 500 of a thrown error also carries it in the body; coded 5xx bodies ({error:'overloaded'}...) keep their shape for the SDK
                if (thrown) body = JSON.stringify({ error: 'internal', request_id: requestId });
                let flow = '(unmatched)';
                try { flow = routeTemplate(new URL(req.url, 'http://x').pathname); } catch { /* unparsable url */ }
                let code = '';
                if (!thrown && !passthrough && typeof body === 'string') { try { const c = JSON.parse(body)?.error; if (typeof c === 'string' && /^[a-z_]{1,40}$/.test(c)) code = c; } catch { /* no code */ } }
                errorReport?.http({ method: req.method || 'GET', flow, status, err: thrown, requestId, note: passthrough ? 'connector upstream status passed through' : code || 'server error response' });
            }
            res.writeHead(status, { ...headers, ...extra });
            res.end(body ?? '');
            // counts, bytes, ms and status only. A 404 (unknown app or route) is never metered, so garbage app ids cannot create rows.
            if (ukind && usage && status !== 404) usage.record({ appId, kind: ukind, status, ms: Date.now() - t0, rows: urows, bytes: ubytes }).catch(() => {});
            log(JSON.stringify({ ts: new Date().toISOString(), event: 'request', appId, route, status, ms: Date.now() - t0 }));
        };
        const sendJson = (status, obj) => send(status, JSON.stringify(obj), { 'content-type': 'application/json' });
        try {
            const url = new URL(req.url, 'http://x');
            if (url.pathname === '/health' && req.method === 'GET') return sendJson(200, { ok: true });
            if (url.pathname === '/admin' || url.pathname.startsWith('/admin/')) {
                route = 'admin';
                appId = /^\/admin\/apps\/([^/]+)/.exec(url.pathname)?.[1]?.slice(0, 63) || '-';
                if (!admin) return sendJson(404, { error: 'not_found' });
                const ip = req.headers['fly-client-ip'] || req.socket.remoteAddress || '';
                const out = await admin({ method: req.method, pathname: url.pathname, query: url.searchParams, headers: req.headers, ip, readBody: (limit) => readJson(req, limit) });
                return out.body === undefined ? send(out.status, '') : sendJson(out.status, out.body);
            }
            if (inflight >= maxInflight) { route = 'shed'; return send(503, JSON.stringify({ error: 'overloaded' }), { 'content-type': 'application/json', 'retry-after': '1' }); }
            inflight++; counted = true;
            if (notifyHttp) { // end-user notifications (platform/notify): answers null for any other path
                const nout = await notifyHttp.handle(req, url, req.headers['fly-client-ip'] || req.socket.remoteAddress || '');
                if (nout) { appId = nout.appId; route = 'notify'; if (url.pathname.endsWith('/notify/me') && req.method === 'POST') ukind = kindForRoute('notify/me'); headers = { ...headers, ...nout.headers }; return send(nout.status, nout.body); }
            }
            if (verifyHttp) { // vibe.verify (platform/verify): answers null for any other path; 503 verify_unavailable while the feature is off
                const vout = await verifyHttp.handle(req, url, req.headers['fly-client-ip'] || req.socket.remoteAddress || '');
                if (vout) { appId = vout.appId; route = `verify/${vout.op}`; if (req.method === 'POST') ukind = kindForRoute(route); headers = { ...headers, ...vout.headers }; return send(vout.status, vout.body); }
            }
            if (googleAuth) { // Google sign-in (auth/google.js): answers null for any other path; 404 while GOOGLE_AUTH_ENABLED is off
                const gout = await googleAuth.handle(req, url, req.headers['fly-client-ip'] || req.socket.remoteAddress || '');
                if (gout) { appId = gout.appId; route = gout.route; headers = { ...headers, ...gout.headers }; return send(gout.status, gout.body); }
            }
            if (connectWebhook && url.pathname === CONNECT_WEBHOOK_PATH) { // the ONE platform Stripe Connect webhook (pay/connect.js); called by Stripe, never a browser
                route = 'pay/connect-webhook';
                if (req.method !== 'POST') return sendJson(405, { error: 'method_not_allowed' });
                const raw = await readRaw(req, MAX_WEBHOOK_BYTES);
                if (raw.error) return sendJson(raw.error, { error: 'request_too_large' });
                const out = await connectWebhook({ ip: req.headers['fly-client-ip'] || req.socket.remoteAddress || '', rawBody: raw.value, signature: req.headers['stripe-signature'] });
                return send(out.status, JSON.stringify(out.body), { 'content-type': 'application/json', ...(out.headers || {}) });
            }
            const pm = payHttp ? PAY_ROUTE.exec(url.pathname) : null; // creator-keyed Stripe checkout: /<app>/pay/{checkout,orders,webhook}
            if (pm) {
                [, appId] = pm; route = `pay/${pm[2]}`; if (req.method === 'POST') ukind = kindForRoute(route);
                const out = await payHttp.handle({ op: pm[2], appId, req, ip: req.headers['fly-client-ip'] || req.socket.remoteAddress || '' });
                headers = { ...headers, ...out.headers };
                return out.body === undefined ? send(out.status, '') : sendJson(out.status, out.body);
            }
            const m = ROUTE.exec(url.pathname);
            if (!m) return sendJson(404, { error: 'not_found' });
            [, appId, route] = m;
            const app = await appStore.get(appId);
            if (!app) return sendJson(404, { error: 'unknown_app' });
            const origin = req.headers.origin;
            const okOrigin = origin ? originAllowed(origin, appId, app, baseDomain) : true;
            if (origin && okOrigin) headers = { ...headers, 'access-control-allow-origin': origin, vary: 'Origin' };
            if (req.method === 'OPTIONS') {
                if (!origin || !okOrigin) return sendJson(403, { error: 'origin_not_allowed' });
                return send(204, '', { 'access-control-allow-methods': 'POST', 'access-control-allow-headers': 'content-type, authorization', 'access-control-max-age': '600' });
            }
            if (req.method !== 'POST') return sendJson(405, { error: 'method_not_allowed' });
            if (!okOrigin) return sendJson(403, { error: 'origin_not_allowed' });
            if (!app.enabled) return sendJson(403, { error: 'app_disabled' });
            if (route === 'ai/vision') {
                if (!vision.enabled) return sendJson(503, { error: 'vision_unavailable', message: VISION_MESSAGE.vision_unavailable });
                if (visionRequests >= MAX_VISION_REQUESTS) return send(503, JSON.stringify({ error: 'busy' }), { 'content-type': 'application/json', 'retry-after': '2' });
                visionRequests++;
                res.once('close', () => { visionRequests--; });
            }
            if (route !== 'api' && route !== 'ai' && route !== 'ai/vision') ukind = kindForRoute(route); // api and ai are metered by the meter, with their connector and spend
            const isUpload = route === 'storage/upload';
            const body = isUpload ? await readRaw(req, MAX_UPLOAD_BYTES) : await readJson(req, route === 'ai/vision' ? VISION_MAX_BODY : MAX_BODY);
            if (body.error) return sendJson(body.error, { error: body.error === 413 ? 'request_too_large' : 'bad_json' });
            const ip = req.headers['fly-client-ip'] || req.socket.remoteAddress || '';
            let result;
            if (route === 'db') {
                const gate = await limiter.check({ appId, ip });
                if (!gate.ok) return sendJson(gate.reason === 'app_disabled' ? 403 : 429, { error: gate.reason });
                const bearer = /^Bearer (\S+)$/.exec(String(req.headers.authorization || ''))?.[1];
                const out = await handleDb({ body: body.value, bearer, appId, auth: authService, executor: dataExecutor, limitsFor, submitGuard, ip });
                urows = Array.isArray(out.body?.rows) ? out.body.rows.length : 0;
                return sendJson(out.status, out.body);
            }
            if (route.startsWith('storage/')) {
                const gate = await limiter.check({ appId, ip });
                if (!gate.ok) return sendJson(gate.reason === 'app_disabled' ? 403 : 429, { error: gate.reason });
                const bearer = /^Bearer (\S+)$/.exec(String(req.headers.authorization || ''))?.[1];
                const out = await handleStorage({ op: route.slice(8), bearer, query: url.searchParams, contentType: req.headers['content-type'], body: isUpload ? body.value : undefined, json: isUpload ? undefined : body.value, appId, auth: authService, storage: storageService });
                if (isUpload && out.status === 200) ubytes = body.value.length;
                return sendJson(out.status, out.body);
            }
            if (route.startsWith('auth/')) {
                const gate = await limiter.check({ appId, ip });
                if (!gate.ok) return sendJson(gate.reason === 'app_disabled' ? 403 : 429, { error: gate.reason });
                const bearer = /^Bearer (\S+)$/.exec(String(req.headers.authorization || ''))?.[1];
                const out = await handleAuth({ op: route.slice(5), body: body.value, bearer, ip, appId, svc: authService });
                return sendJson(out.status, out.body);
            }
            if (route === 'ai/vision') { // one photo and a question from a signed-in end user (vibe-proxy/vision.js); 503 while off
                const bearer = /^Bearer (\S+)$/.exec(String(req.headers.authorization || ''))?.[1];
                result = await vision.handle({ req: body.value, appId, ip, bearer });
            } else if (route === 'ai') {
                result = await aiChat({ req: body.value, appId, ip, apiKey: openRouterKey, directKey: openAiDirectKey, fetchImpl, limiter: aiLimiter, meter, log });
            } else {
                const own = app.manifest?.connectors && Object.keys(app.manifest.connectors).length ? app.manifest : null;
                if (own && !validateManifest(own).ok) return sendJson(500, { error: 'bad_app_manifest' });
                const manifest = resolveManifest(own);
                const secret = manifest.connectors[body.value.connector]?.secret;
                const secrets = secret ? { [secret.name]: await secretStore.get(appId, secret.name) } : {};
                result = await guardedProxy({ limiter, meter, appId, ip, req: body.value, manifest, secrets, fetchImpl, resolve });
                // a connector's own 5xx is passed through untouched (body included); our own upstream_* failures are JSON with an error code
                if (result.status >= 500) { try { passthrough = !/^(upstream_|redirect_blocked|response_too_large|limiter_)/.test(String(JSON.parse(result.body)?.error ?? '')); } catch { passthrough = true; } }
            }
            return send(result.status, result.body, result.headers);
        } catch (e) {
            // Name and database/system code only: an error message can carry request values, so it is never logged.
            log(JSON.stringify({ ts: new Date().toISOString(), event: 'error', appId, route, name: typeof e?.name === 'string' ? e.name.slice(0, 40) : 'Error', code: typeof e?.code === 'string' && /^[A-Za-z0-9_]{1,20}$/.test(e.code) ? e.code : undefined }));
            thrown = e instanceof Error ? e : new Error(String(e?.message ?? e));
            if (res.headersSent) { try { errorReport?.http({ method: req.method || 'GET', flow: (() => { try { return routeTemplate(new URL(req.url, 'http://x').pathname); } catch { return '(unmatched)'; } })(), status: 500, err: thrown, requestId: requestIdOf(req) }); } catch { /* never */ } res.destroy(); return undefined; }
            return sendJson(500, { error: 'internal' });
        } finally {
            if (counted) inflight--;
        }
    };
}
