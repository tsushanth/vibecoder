// End to end through the real routes: the userId-in-the-body bypass, the per-person and per-IP caps, the global budget, the kill
// switch and the other costed routes. Nothing here contacts a database, a worker or a model provider.
import '../helpers/env.mjs';
process.env.APP_EVENTS_TEST = '1'; // the usage-event recorder is off under NODE_ENV=test unless a test opts in
import test, { before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import { listen } from '../helpers/http.mjs';
import { stubSupabase } from '../helpers/supabaseStub.mjs';
const { supabase } = await import('../../config/database.js');

// A stateful stand-in for the two tables the guard touches.
const usage = []; let usageSeq = 0; const events = []; let projectOwner = 'nobody'; let publicStamp = 's1'; let bundleFetches = 0;
const PUBLIC_ID = '11111111-2222-4333-8444-555555555555';
stubSupabase(supabase, (q) => {
    if (q.table === 'subscription_usage') {
        if (q.op === 'insert') { const r = { id: ++usageSeq, ...q.payload }; usage.push(r); return { data: { id: r.id }, error: null }; }
        if (q.op === 'delete') { const id = q.filters.find((f) => f[0] === 'eq' && f[1] === 'id')?.[2]; const i = usage.findIndex((r) => r.id === id); if (i >= 0) usage.splice(i, 1); return { data: null, error: null }; }
        const eq = (c) => q.filters.find((f) => f[0] === 'eq' && f[1] === c)?.[2];
        const gte = q.filters.find((f) => f[0] === 'gte')?.[2];
        const mine = usage.filter((r) => r.user_id === eq('user_id') && r.action_type === eq('action_type') && (!gte || r.created_at >= gte));
        return { data: mine.map((r) => ({ id: r.id })), count: mine.length, error: null };
    }
    if (q.table === 'app_events' && q.op === 'insert') { events.push(q.payload); return { data: null, error: null }; }
    if (q.table === 'users') return { data: null, error: null }; // an anonymous id: no users row, so no email
    if (q.table === 'projects' && q.single && q.op === 'select') {
        const id = q.filters.find((f) => f[0] === 'eq' && f[1] === 'id')?.[2];
        if (id === 'p-fail') return { data: { id, initial_prompt: 'a habit tracker', status: 'failed', creator_id: projectOwner }, error: null };
        if (id === 'p-ok') return { data: { id, title: 'T', creator_id: projectOwner, bundle: 'QQ==', github_repo: 'repo1', free_tweaks_remaining: 3 }, error: null };
        if (id === PUBLIC_ID) return { data: { id, title: 'Pub', description: 'd', bundle: null, github_repo: 'repo-pub', creator_id: 'someone', creator_name: 'S', updated_at: publicStamp }, error: null };
    }
    if (q.table === 'projects' && q.op === 'insert') return { data: { id: q.payload?.id }, error: null };
    if (q.table === 'projects' && q.single) return { data: null, error: { code: 'PGRST116' } };
    if (q.single) return { data: null, error: { code: 'PGRST116' } };
    return { data: [], error: null };
});
// Tokens: "tok-<userId>" is valid, "expired-<userId>" is an expired session, anything else is garbage.
let getUserCalls = 0;
const NEW_USER = (id) => ({ id, created_at: new Date().toISOString() });
const OLD_USER = (id) => ({ id, created_at: '2020-01-01T00:00:00.000Z' });
supabase.auth.getUser = async (t) => {
    getUserCalls++;
    t = String(t);
    if (t.startsWith('tok-')) return { data: { user: NEW_USER(t.slice(4)) }, error: null };      // a fresh account
    if (t.startsWith('old-')) return { data: { user: OLD_USER(t.slice(4)) }, error: null };      // an established account
    if (t.startsWith('rate-')) return { data: { user: null }, error: { status: 429, name: 'AuthApiError', message: 'rate limit' } };   // Supabase says: not now
    if (t.startsWith('down-')) throw new Error('network down');                                    // the sign-in service is unreachable
    if (t.startsWith('err503-')) return { data: { user: null }, error: { status: 503, name: 'AuthRetryableFetchError', message: 'upstream' } };
    return { data: { user: null }, error: { status: 401, message: 'bad or expired token' } };
};
const { default: projects } = await import('../../routes/projects.routes.js');
const { costGuard } = await import('../../lib/costGuard.js');
const { generateAuthStats } = await import('../../lib/generateAuth.js');
const { signInternalAuth, internalKey } = await import('../../lib/internalAuth.js');
const { _clearAuthCache } = await import('../../lib/verifiedUser.js');
const { createGenerateAuthRouter } = await import('../../routes/generateAuth.routes.js');
const { decisionSink } = await import('../../lib/costDecisions.js');

const realFetch = globalThis.fetch; let workerThrow = null; let workerCalls = 0, workerStatus = 200, workerBody = '{"ok":true}', modelCalls = 0, srv;
before(async () => {
    process.env.ANTHROPIC_API_KEY = ['fake', 'model', 'key'].join('-'); // assembled so the push scanner does not read a fake as a secret
    globalThis.fetch = (url, o = {}) => {
        const u = new URL(String(url));
        if (u.hostname === '127.0.0.1') return realFetch(url, o);
        if (u.hostname === 'api.anthropic.com') {
            modelCalls++;
            return Promise.resolve(new Response(JSON.stringify({ model: 'x', usage: {}, content: [{ text: '{"summary":"A small app.","features":["one","two","three"],"style":"clean"}' }] }), { status: 200, headers: { 'content-type': 'application/json' } }));
        }
        if (u.pathname === '/health') return Promise.resolve(new Response('{}', { status: 200 })); // the worker is there: a 502 from a dispatch stays unexplained (see worker-unavailable.test.mjs)
        if (u.pathname === '/generate') { workerCalls++; if (workerThrow) return Promise.reject(workerThrow()); }
        if (u.pathname.startsWith('/bundle/')) { bundleFetches++; return Promise.resolve(new Response(JSON.stringify({ bundle: 'QUJD' }), { status: 200, headers: { 'content-type': 'application/json' } })); }
        return Promise.resolve(new Response(workerBody, { status: workerStatus, headers: { 'content-type': workerBody.startsWith('data:') ? 'text/event-stream' : 'application/json' } }));
    };
    costGuard.setDecisionSink(decisionSink((await import('../../lib/appEventsInstance.js')).appEvents, { everyMs: 0 }));
    const { default: deployRoutes } = await import('../../routes/deploy.routes.js');
    const { createAuthRouter } = await import('../../routes/auth.routes.js');
    const app = express(); app.set('trust proxy', true); app.use(express.json({ limit: '50mb' }));
    app.use('/api/deploy', deployRoutes); app.use('/api/auth', createAuthRouter());
    app.use('/api/generate-auth', createGenerateAuthRouter({ workerSecret: process.env.WORKER_SECRET }));
    app.use('/api/projects', projects);
    srv = await listen(app);
    await new Promise((r) => setTimeout(r, 100));
});
after(async () => { globalThis.fetch = realFetch; await srv.close(); });
const ENV_KEYS = ['COST_USER_MODE', 'COST_IP_READ_PER_HOUR', 'COST_IP_HEAVY_PER_HOUR', 'COST_IP_REGISTER_PER_HOUR', 'COST_ESTABLISHED_RESERVE', 'COST_IP_DAILY_SHARE', 'COST_USER_RETRY_PER_DAY', 'COST_IP_IDEAS_PER_HOUR', 'FLY_APP_NAME', 'GENERATE_AUTH_MODE', 'COST_GUARD_MODE', 'VIBEBUILD_BUDGET_MODE', 'VIBEBUILD_DAILY_BUDGET_USD', 'VIBEBUILD_KILL_SWITCH', 'VIBEBUILD_FAIR_USE_DAILY_GENERATIONS',
    'COST_IP_BUILDS_PER_HOUR', 'COST_IP_ANON_LLM_PER_HOUR', 'COST_IP_LLM_PER_HOUR', 'COST_USER_GENERATE_PER_HOUR', 'COST_USER_PLAN_PER_HOUR', 'COST_NEW_RESERVE'];
beforeEach(() => { for (const k of ENV_KEYS) delete process.env[k]; process.env.COST_GUARD_MODE = 'enforce'; process.env.COST_ESTABLISHED_RESERVE = '0'; Object.assign(process.env, { VIBEBUILD_PRICE_GENERATE_USD: '0.10', VIBEBUILD_PRICE_RETRY_USD: '0.10', VIBEBUILD_PRICE_TWEAK_USD: '0.05' }); getUserCalls = 0; _clearAuthCache(); events.length = 0; projectOwner = 'nobody'; publicStamp = 's1'; bundleFetches = 0; workerBody = '{"ok":true}'; workerThrow = null; workerCalls = 0; workerStatus = 200; modelCalls = 0; usage.length = 0; costGuard.reset(); generateAuthStats.reset(); });

const quiet = async (fn) => { const o = [console.log, console.warn, console.error]; console.log = console.warn = console.error = () => {}; try { return await fn(); } finally { [console.log, console.warn, console.error] = o; } };
let n = 0; const uid = (p = 'cg-user') => `${p}-${++n}`;
let ipn = 0; const freshIp = () => `10.${Math.floor(++ipn / 250)}.${ipn % 250}.9`;
const bearer = (u) => ({ authorization: `Bearer tok-${u}` });
const post = (path, body, headers = {}) => quiet(async () => {
    const r = await realFetch(`${srv.base}/api/projects${path}`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-forwarded-for': freshIp(), ...headers }, body: JSON.stringify(body) });
    const text = await r.text(); let json = null; try { json = JSON.parse(text); } catch { /* an SSE body */ }
    return { status: r.status, json, text, headers: r.headers };
});
const waitEvents = () => new Promise((r) => setTimeout(r, 80));
const gen = (userId, headers = {}, extra = {}) => post('/generate', { prompt: 'a habit tracker with streaks', userId, stream: false, ...extra }, headers);

// ---------- identity: the bypass ----------

test('BYPASS (before the fix): with the gate in its default report mode a made-up id is accepted, which is why enforce mode exists', async () => {
    assert.equal((await gen(uid())).status, 200); // no token, invented id: still served in report mode (the rollout default)
});

test('enforce: a body userId that is not the token\'s user is refused with 403 and never reaches the worker', async () => {
    process.env.GENERATE_AUTH_MODE = 'enforce';
    const attacker = uid('attacker'), victim = uid('victim');
    const r = await gen(victim, bearer(attacker));
    assert.equal(r.status, 403); assert.equal(r.json.code, 'identity_mismatch');
    assert.equal(workerCalls, 0); assert.equal(usage.length, 0);
});

test('enforce: random user ids without a token, or with a garbage or expired token, are 401 (auth_required) - stream or not', async () => {
    process.env.GENERATE_AUTH_MODE = 'enforce';
    for (const stream of [false, true]) {
        for (const headers of [{}, { authorization: 'Bearer garbage' }, { authorization: 'Bearer expired-x' }]) {
            const r = await gen(uid('random'), headers, { stream });
            assert.equal(r.status, 401); assert.equal(r.json.code, 'auth_required');
        }
    }
    assert.equal(workerCalls, 0);
});

test('enforce: a minted anonymous id can no longer act on tweak, retry, export-apk, fork or save either (no anonymous exemption)', async () => {
    process.env.GENERATE_AUTH_MODE = 'enforce';
    const a = uid('anon');
    for (const [path, body] of [['/p1/tweak', { userId: a, tweakDescription: 'make it blue' }], ['/p1/retry', { userId: a }], ['/p1/export-apk', { userId: a }], ['/p1/fork', { userId: a }],
        ['/save', { title: 't', bundle: 'QQ==', creatorId: a }]]) {
        const r = await post(path, body);
        assert.equal(r.status, 401, path); assert.equal(r.json.code, 'auth_required', path);
    }
    const mismatch = await post('/p1/tweak', { userId: uid('victim'), tweakDescription: 'x' }, bearer(a));
    assert.equal(mismatch.status, 403);
    assert.equal(workerCalls, 0);
});

test('report mode keeps the old behaviour on those routes (anonymous id passes the actor check and reaches the project lookup)', async () => {
    const r = await post('/p1/tweak', { userId: uid('anon'), tweakDescription: 'make it blue' });
    assert.equal(r.status, 404); // project not found: it got past the identity step exactly as before
});

test('valid user, enforce: builds, and the project is created for the token\'s user', async () => {
    process.env.GENERATE_AUTH_MODE = 'enforce';
    const u = uid();
    assert.equal((await gen(u, bearer(u))).status, 200);
    assert.equal(workerCalls, 1); assert.equal(usage.filter((r) => r.user_id === u).length, 1);
});

test('old streaming clients (stream:true) with a valid token still get their SSE stream', async () => {
    process.env.GENERATE_AUTH_MODE = 'enforce';
    const u = uid();
    const r = await gen(u, { ...bearer(u), 'x-platform': 'android', 'x-app-version': '2.5.0' }, { stream: true });
    assert.equal(r.status, 200); assert.match(r.text, /"type":"queued"/);
});

test('the Telegram bot path (signed internal header, loopback) is let through and not capped by IP', async () => {
    process.env.GENERATE_AUTH_MODE = 'enforce'; process.env.COST_IP_BUILDS_PER_HOUR = '1';
    for (let i = 0; i < 3; i++) {
        const tg = uid('tg_');
        const r = await gen(tg, { 'x-internal-auth': signInternalAuth(internalKey(), tg), 'x-forwarded-for': '127.0.0.1' });
        assert.equal(r.status, 200);
    }
});

test('replay: a captured internal header is bound to one user (another id is refused); a captured token replayed is bound by that user\'s caps', async () => {
    process.env.GENERATE_AUTH_MODE = 'enforce'; process.env.COST_USER_GENERATE_PER_HOUR = '2';
    const owner = uid('tg_'), other = uid('tg_');
    const header = signInternalAuth(internalKey(), owner);
    assert.equal((await gen(other, { 'x-internal-auth': header })).status, 401);
    const u = uid();
    const statuses = [];
    for (let i = 0; i < 4; i++) statuses.push((await gen(u, bearer(u))).status); // the same token over and over
    assert.deepEqual(statuses, [200, 200, 429, 429]);
});

// ---------- caps ----------

test('per-person daily cap under concurrency: never more builds than the cap', async () => {
    process.env.GENERATE_AUTH_MODE = 'enforce'; process.env.VIBEBUILD_FAIR_USE_DAILY_GENERATIONS = '3';
    const u = uid();
    const rs = await Promise.all(Array.from({ length: 12 }, () => gen(u, bearer(u))));
    const ok = rs.filter((r) => r.status === 200).length;
    assert.ok(ok <= 3, `${ok} builds started`); assert.equal(workerCalls, ok); assert.equal(usage.filter((r) => r.user_id === u).length, ok);
    for (const r of rs.filter((x) => x.status !== 200)) { assert.equal(r.status, 429); assert.equal(r.json.code, 'fair_use_limit'); }
    // and sequentially after the burst the cap still holds
    for (let i = 0; i < 3; i++) await gen(u, bearer(u));
    assert.ok(usage.filter((r) => r.user_id === u).length <= 3);
});

test('per-person hourly cap under concurrency: exactly the cap is admitted', async () => {
    process.env.GENERATE_AUTH_MODE = 'enforce'; process.env.COST_USER_GENERATE_PER_HOUR = '2';
    const u = uid();
    const rs = await Promise.all(Array.from({ length: 10 }, () => gen(u, bearer(u))));
    assert.equal(rs.filter((r) => r.status === 200).length, 2); assert.equal(workerCalls, 2);
    assert.ok(rs.filter((r) => r.status === 429).every((r) => r.json.code === 'user_hourly'));
});

test('per-IP cap bounds id-minting even while the identity gate is still in report mode', async () => {
    process.env.COST_IP_BUILDS_PER_HOUR = '4';
    const headers = { 'x-forwarded-for': '203.0.113.50' };
    const out = [];
    for (let i = 0; i < 8; i++) out.push((await post('/generate', { prompt: 'a habit tracker with streaks', userId: uid('minted'), stream: false }, headers)).status);
    assert.deepEqual(out, [200, 200, 200, 200, 429, 429, 429, 429]);
    assert.equal(workerCalls, 4);
});

test('the per-IP refusal is a 429 with a plain sentence the old app prints as it is', async () => {
    process.env.COST_IP_BUILDS_PER_HOUR = '1';
    const h = { 'x-forwarded-for': '203.0.113.51' };
    await post('/generate', { prompt: 'a habit tracker with streaks', userId: uid(), stream: false }, h);
    const r = await post('/generate', { prompt: 'a habit tracker with streaks', userId: uid(), stream: false }, h);
    assert.equal(r.status, 429); assert.equal(r.json.code, 'ip_limit'); assert.match(r.json.error, /^[A-Za-z0-9 ,.'-]+$/);
});

// ---------- global budget and kill switch ----------

test('global budget (enforce): bookings stop at the ceiling for everyone, and a build that never starts gives its booking back', async () => {
    process.env.VIBEBUILD_BUDGET_MODE = 'enforce'; process.env.VIBEBUILD_DAILY_BUDGET_USD = '0.20'; // two builds at 0.10
    assert.equal((await gen(uid())).status, 200); assert.equal((await gen(uid())).status, 200);
    const third = await gen(uid());
    assert.equal(third.status, 429); assert.equal(third.json.code, 'daily_capacity');
    assert.equal(workerCalls, 2);
});

test('a refused dispatch (worker 500) releases the daily reservation, the hourly slot and the budget', async () => {
    process.env.VIBEBUILD_BUDGET_MODE = 'enforce'; process.env.VIBEBUILD_DAILY_BUDGET_USD = '0.10'; process.env.COST_USER_GENERATE_PER_HOUR = '1';
    const u = uid();
    workerStatus = 503;
    await gen(u);
    assert.equal(usage.filter((r) => r.user_id === u).length, 0);
    workerStatus = 200;
    assert.equal((await gen(u)).status, 200); // budget, hourly slot and daily row were all given back
});

test('budget store down (D5): enforce (the default) answers 503 "temporarily unavailable" with no worker call; report mode and VIBEBUILD_BUDGET_FAIL_OPEN still build', async () => {
    const { MemorySpendStore } = await import('../../lib/costGuard.js');
    const proto = MemorySpendStore.prototype.book;
    MemorySpendStore.prototype.book = async () => { throw new Error('db down'); };
    try {
        process.env.VIBEBUILD_BUDGET_MODE = 'enforce';
        const r = await gen(uid());
        assert.equal(r.status, 503); assert.equal(r.json.code, 'budget_unavailable'); assert.match(r.json.error, /temporarily unavailable/i);
        assert.equal(r.headers.get('retry-after'), '120'); assert.equal(workerCalls, 0);
        delete process.env.VIBEBUILD_BUDGET_MODE;
        assert.equal((await gen(uid())).status, 503);
        process.env.VIBEBUILD_BUDGET_MODE = 'report';
        assert.equal((await gen(uid())).status, 200); assert.equal(workerCalls, 1);
        process.env.VIBEBUILD_BUDGET_MODE = 'enforce'; process.env.VIBEBUILD_BUDGET_FAIL_OPEN = 'true';
        assert.equal((await gen(uid())).status, 200);
    } finally { MemorySpendStore.prototype.book = proto; delete process.env.VIBEBUILD_BUDGET_FAIL_OPEN; }
});

test('capacity refusal: a 429 that says try again later, in the language of the request', async () => {
    process.env.VIBEBUILD_DAILY_BUDGET_USD = '0.10'; process.env.COST_NEW_RESERVE = '0';
    assert.equal((await gen(uid())).status, 200);
    const r = await gen(uid(), { 'accept-language': 'es-ES,es;q=0.9' });
    assert.equal(r.status, 429); assert.equal(r.json.code, 'daily_capacity'); assert.match(r.json.error, /más tarde/);
    assert.equal(r.headers.get('retry-after'), '1800');
    const en = await gen(uid());
    assert.equal(en.status, 429); assert.equal(en.json.error, 'Building is very busy right now. Please try again later.');
});

test('kill switch: every costed route answers 503 with Retry-After, whatever the other modes say; garbage values also stop it', async () => {
    for (const v of ['on', 'maybe']) {
        process.env.VIBEBUILD_KILL_SWITCH = v;
        const r = await gen(uid());
        assert.equal(r.status, 503); assert.equal(r.json.code, 'paused'); assert.equal(r.headers.get('retry-after'), '600');
        assert.equal((await post('/plan', { prompt: 'a todo app' })).status, 503);
    }
    assert.equal(workerCalls, 0); assert.equal(modelCalls, 0);
    process.env.VIBEBUILD_KILL_SWITCH = 'off';
    assert.equal((await gen(uid())).status, 200);
});

// ---------- the other money routes ----------

test('plan: a made-up body userId per request is NOT a fresh quota (limits follow the verified token, else the address)', async () => {
    process.env.COST_IP_ANON_LLM_PER_HOUR = '3';
    const h = { 'x-forwarded-for': '203.0.113.60' };
    const out = [];
    for (let i = 0; i < 6; i++) out.push((await post('/plan', { prompt: 'a todo app', userId: uid('fake') }, h)).status);
    assert.deepEqual(out, [200, 200, 200, 429, 429, 429]);
    assert.equal(modelCalls, 3);
});

test('plan: a signed-in person is limited per person, not per address', async () => {
    process.env.COST_USER_PLAN_PER_HOUR = '2'; process.env.COST_IP_ANON_LLM_PER_HOUR = '1';
    const u = uid(), h = { ...bearer(u), 'x-forwarded-for': '203.0.113.61' };
    const out = [];
    for (let i = 0; i < 4; i++) out.push((await post('/plan', { prompt: 'a todo app' }, h)).status);
    assert.deepEqual(out, [200, 200, 429, 429]);
});

test('suggest-ideas was unlimited: now a per-IP window, and over it the built-in ideas are served (200) with no model call', async () => {
    process.env.COST_IP_IDEAS_PER_HOUR = '2';
    const h = { 'x-forwarded-for': '203.0.113.62' };
    const out = [];
    for (let i = 0; i < 5; i++) { const r = await post('/suggest-ideas', {}, h); out.push(r.status); assert.ok(r.json.success && r.json.suggestions.length > 0); }
    assert.deepEqual(out, [200, 200, 200, 200, 200]);
    assert.equal(modelCalls, 2);
});

test('stats endpoint reports the guard (mode, ceiling, counters) behind the worker secret and holds no ids', async () => {
    process.env.COST_IP_BUILDS_PER_HOUR = '1';
    const h = { 'x-forwarded-for': '203.0.113.70' };
    const secretUser = uid('very-private-user');
    await post('/generate', { prompt: 'a habit tracker with streaks', userId: secretUser, stream: false }, h);
    await post('/generate', { prompt: 'a habit tracker with streaks', userId: secretUser, stream: false }, h);
    assert.equal((await realFetch(`${srv.base}/api/generate-auth/stats`)).status, 401);
    const j = await (await realFetch(`${srv.base}/api/generate-auth/stats`, { headers: { 'x-worker-secret': process.env.WORKER_SECRET } })).json();
    assert.equal(j.costGuard.mode, 'enforce'); assert.equal(j.costGuard.budgetMode, 'enforce'); assert.equal(j.costGuard.ceilingUsd, 10);
    assert.equal(j.costGuard.ceilingRule.maxUsd, 150); assert.equal(j.costGuard.ceilingRule.perCreatorUsd, 0.5);
    assert.equal(j.costGuard.totals.ip_limit, 1);
    assert.doesNotMatch(JSON.stringify(j), /very-private-user|203\.0\.113/);
});

// ---------- H2: only a REJECTED dispatch is refunded ----------

test('a build that STARTED is never refunded: a stream with no result keeps the hourly slot, the daily row and the budget (web sends stream:true)', async () => {
    process.env.GENERATE_AUTH_MODE = 'enforce'; process.env.VIBEBUILD_BUDGET_MODE = 'enforce'; process.env.VIBEBUILD_DAILY_BUDGET_USD = '0.10'; process.env.COST_USER_GENERATE_PER_HOUR = '1';
    const u = uid();
    const first = await gen(u, bearer(u), { stream: true });   // the worker answers 200 and the stream ends with no result
    assert.equal(first.status, 200); assert.equal(workerCalls, 1);
    assert.equal(usage.filter((r) => r.user_id === u).length, 1, 'the daily row stays');
    const out = [];
    for (let i = 0; i < 6; i++) out.push((await gen(u, bearer(u), { stream: true })).status);
    assert.deepEqual(out, [429, 429, 429, 429, 429, 429]);       // the hourly slot stays too
    const other = uid();
    assert.equal((await gen(other, bearer(other), { stream: true })).status, 429);   // and the budget (one build) is spent for everyone
    assert.equal(workerCalls, 1);
});

test('a worker error INSIDE the stream (build started, then failed) is not refunded either', async () => {
    process.env.GENERATE_AUTH_MODE = 'enforce'; process.env.VIBEBUILD_BUDGET_MODE = 'enforce'; process.env.VIBEBUILD_DAILY_BUDGET_USD = '0.10';
    workerBody = 'data: {"type":"status","message":"working"}\n\ndata: {"type":"error","error":"boom"}\n\n';
    const u = uid();
    assert.equal((await gen(u, bearer(u), { stream: true })).status, 200);
    const v = uid();
    assert.equal((await gen(v, bearer(v), { stream: true })).status, 429);
    assert.equal(workerCalls, 1);
});

test('a dispatch the worker REJECTS (non-2xx before anything started) IS refunded, stream or not', async () => {
    process.env.VIBEBUILD_BUDGET_MODE = 'enforce'; process.env.VIBEBUILD_DAILY_BUDGET_USD = '0.10'; process.env.COST_USER_GENERATE_PER_HOUR = '1';
    const u = uid();
    workerStatus = 503;
    await gen(u, {}, { stream: true });
    workerStatus = 200;
    assert.equal((await gen(u, {}, { stream: true })).status, 200);   // slot, row and budget were all given back, so this one is admitted
    assert.equal(usage.filter((r) => r.user_id === u).length, 1);
});

test('a build that the worker accepted (async path) keeps its slot and its booking', async () => {
    process.env.VIBEBUILD_BUDGET_MODE = 'enforce'; process.env.VIBEBUILD_DAILY_BUDGET_USD = '0.10';
    assert.equal((await gen(uid())).status, 200);
    assert.equal((await gen(uid())).status, 429);
});

// ---------- H3: nobody can burn the day for everybody ----------

test('LOCKOUT (end to end): one address cannot spend more than its share of the day, and another address still builds', async () => {
    process.env.VIBEBUILD_BUDGET_MODE = 'enforce'; process.env.COST_IP_BUILDS_PER_HOUR = '1000';
    const h = { 'x-forwarded-for': '198.51.100.99' };
    const out = [];
    for (let i = 0; i < 20; i++) out.push((await post('/generate', { prompt: 'a habit tracker with streaks', userId: uid('acct'), stream: false }, h)).status);
    assert.equal(out.filter((x) => x === 200).length, 15);       // 15% of 10 USD at 0.10 a build
    assert.equal(workerCalls, 15);
    assert.equal((await gen(uid())).status, 200);
});

test('LOCKOUT (end to end): a factory of fresh accounts on many addresses stops at the unestablished share, and an established account still builds', async () => {
    process.env.GENERATE_AUTH_MODE = 'enforce'; process.env.VIBEBUILD_BUDGET_MODE = 'enforce'; process.env.VIBEBUILD_DAILY_BUDGET_USD = '1'; process.env.COST_ESTABLISHED_RESERVE = '0.5';
    const fresh = []; for (let i = 0; i < 8; i++) { const u = uid('fresh'); fresh.push((await gen(u, bearer(u))).status); }
    assert.equal(fresh.filter((x) => x === 200).length, 5);       // 50% of 1 USD at 0.10
    const e = uid('est');
    const r = await gen(e, { authorization: `Bearer old-${e}` });
    assert.equal(r.status, 200);                                    // the reserved share
});

test('the Telegram bot books from a pool of its own (a share of the ceiling), not from the people\'s pools', async () => {
    process.env.VIBEBUILD_BUDGET_MODE = 'enforce'; process.env.VIBEBUILD_DAILY_BUDGET_USD = '1'; process.env.COST_BOT_ANON_SHARE = '0.5';
    const out = [];
    for (let i = 0; i < 8; i++) { const tg = uid('tg_'); out.push((await gen(tg, { 'x-internal-auth': signInternalAuth(internalKey(), tg) })).status); }
    assert.equal(out.filter((x) => x === 200).length, 5);
});

// ---------- M1: report mode is report-only ----------

test('report mode: signed Telegram builds are never counted against the shared loopback address (identity gate in report AND guard in enforce)', async () => {
    process.env.COST_IP_BUILDS_PER_HOUR = '2';        // GENERATE_AUTH_MODE is unset = report
    for (let i = 0; i < 5; i++) {
        const tg = uid('tg_');
        assert.equal((await gen(tg, { 'x-internal-auth': signInternalAuth(internalKey(), tg), 'x-forwarded-for': '127.0.0.1' })).status, 200);
    }
});

test('a header signed with another key (for example the worker secret) is refused in enforce mode and does not skip the address window', async () => {
    process.env.GENERATE_AUTH_MODE = 'enforce';
    const victim = uid('victim');
    const forged = signInternalAuth(['not', 'the', 'internal', 'key', 'at', 'all', 'padding-padding'].join('-'), victim);
    assert.equal((await gen(victim, { 'x-internal-auth': forged })).status, 401);
    const own = signInternalAuth(internalKey(), victim);
    assert.equal((await gen(victim, { 'x-internal-auth': own })).status, 200);
    assert.equal((await gen(victim, { 'x-internal-auth': own })).status, 401, 'the same signed header cannot be used twice');
});

// ---------- M2: dispatch failures give their booking back ----------

test('retry: a worker refusal releases the booking and the slot; a retry has its own daily cap', async () => {
    process.env.GENERATE_AUTH_MODE = 'enforce'; process.env.VIBEBUILD_BUDGET_MODE = 'enforce'; process.env.VIBEBUILD_DAILY_BUDGET_USD = '0.10';
    const u = uid(); projectOwner = u;
    workerStatus = 429;                                       // an explicit refusal (a 5xx would be retried with back-off first)
    assert.equal((await post('/p-fail/retry', { userId: u }, bearer(u))).status, 200);
    await new Promise((r) => setTimeout(r, 250));             // the dispatch continues after the answer
    workerStatus = 200;
    assert.equal((await post('/p-fail/retry', { userId: u }, bearer(u))).status, 200);   // not daily_capacity: nothing was spent
    process.env.VIBEBUILD_BUDGET_MODE = 'off'; process.env.COST_USER_RETRY_PER_DAY = '2';
    const w = uid(); projectOwner = w;
    const codes = [];
    for (let i = 0; i < 4; i++) codes.push((await post('/p-fail/retry', { userId: w }, bearer(w))).status);
    assert.deepEqual(codes, [200, 200, 429, 429]);
});

test('tweak: a worker that refuses before starting releases the booking', async () => {
    process.env.GENERATE_AUTH_MODE = 'enforce'; process.env.VIBEBUILD_BUDGET_MODE = 'enforce'; process.env.VIBEBUILD_DAILY_BUDGET_USD = '0.05';
    const u = uid(); projectOwner = u;
    workerStatus = 503;
    await post('/p-ok/tweak', { userId: u, tweakDescription: 'make it blue' }, bearer(u));
    workerStatus = 200;
    const again = await post('/p-ok/tweak', { userId: u, tweakDescription: 'make it blue' }, bearer(u));
    assert.equal(again.status, 200);                                   // not 429 daily_capacity
});

// ---------- M4: lookups ----------

test('junk bearer tokens from one address cost no more lookups than the address window admits', async () => {
    process.env.GENERATE_AUTH_MODE = 'enforce'; process.env.COST_IP_LOOKUP_PER_HOUR = '10';
    const h = { 'x-forwarded-for': '203.0.113.200' };
    const out = [];
    for (let i = 0; i < 30; i++) out.push((await post('/generate', { prompt: 'a habit tracker with streaks', userId: uid('junk'), stream: false }, { ...h, authorization: `Bearer junk-${i}` })).status);
    assert.equal(out.filter((x) => x === 401).length, 10); assert.equal(out.filter((x) => x === 429).length, 20);
    assert.equal(getUserCalls, 10);
});

test('a sign-in outage is a retryable 503, never "sign in again" (401); a bad token is still 401', async () => {
    process.env.GENERATE_AUTH_MODE = 'enforce';
    for (const t of ['down-u1', 'err503-u1']) {
        const r = await gen('u1', { authorization: `Bearer ${t}` });
        assert.equal(r.status, 503, t); assert.equal(r.json.code, 'auth_unavailable'); assert.equal(r.headers.get('retry-after'), '5');
    }
    assert.equal((await gen('u1', { authorization: 'Bearer garbage' })).status, 401);
    assert.equal(workerCalls, 0);
    const mismatch = await post('/p-ok/tweak', { userId: 'u1', tweakDescription: 'x' }, { authorization: 'Bearer down-u1' });
    assert.equal(mismatch.status, 503);
});

test('the same valid token is looked up once, not on every request (short positive cache)', async () => {
    process.env.GENERATE_AUTH_MODE = 'enforce'; process.env.COST_USER_GENERATE_PER_HOUR = '100'; process.env.COST_IP_BUILDS_PER_HOUR = '100';
    const u = uid();
    for (let i = 0; i < 5; i++) assert.equal((await gen(u, bearer(u))).status, 200);
    assert.equal(getUserCalls, 1);
});

// ---------- M6: the decisions are persisted ----------

test('would-block decisions of EVERY covered route are persisted in report mode with route, mode, cap, version and platform', async () => {
    process.env.COST_GUARD_MODE = 'report'; process.env.COST_IP_BUILDS_PER_HOUR = '1';
    const h = { 'x-forwarded-for': '203.0.113.210', 'x-platform': 'android', 'x-app-version': '2.7.5', 'user-agent': 'okhttp/4.12.0' };
    await post('/generate', { prompt: 'a habit tracker with streaks', userId: uid(), stream: false }, h);
    await post('/generate', { prompt: 'a habit tracker with streaks', userId: uid(), stream: false }, h);          // would be ip_limit
    // identity on the strict routes: a minted anonymous id, no token (report mode lets it through, and records it)
    await post('/p-ok/tweak', { userId: uid('anon'), tweakDescription: 'x' }, { 'x-forwarded-for': '203.0.113.211', 'x-app-version': '2.7.5' });
    await post('/save', { title: 't', bundle: 'QQ==', creatorId: uid('anon') }, { 'x-forwarded-for': '203.0.113.212' });
    await post('/generate', { prompt: 'a habit tracker with streaks', userId: uid() , stream: false }, { 'x-forwarded-for': '203.0.113.213', ...h });
    await waitEvents();
    const rows = events.filter((e) => e.event === 'rate_limited').map((e) => e.props);
    const find = (cap, route) => rows.find((p) => p.cap === cap && p.route === route);
    assert.deepEqual([find('ip_limit', 'generate')?.mode, find('ip_limit', 'generate')?.app_version, find('ip_limit', 'generate')?.source], ['report', '2.7.5', 'android']);
    assert.equal(find('auth_required', 'generate')?.mode, 'report');
    assert.equal(find('auth_required', 'tweak')?.mode, 'report');
    assert.equal(find('auth_required', 'save')?.mode, 'report');
    assert.ok(rows.every((p) => p.cap && p.route && p.mode), 'no event lost its cap (it used to be dropped when not in the enum)');
});

test('enforce refusals are persisted too, and a 503 pause is labelled paused (not "limit")', async () => {
    process.env.VIBEBUILD_KILL_SWITCH = 'on';
    await gen(uid());
    await waitEvents();
    const row = events.map((e) => e.props).find((p) => p.cap === 'paused');
    assert.deepEqual([row?.route, row?.status], ['generate', 503]);
    const refusals = events.filter((e) => e.event === 'build_refused').map((e) => e.props.reason);
    assert.ok(refusals.includes('paused'), JSON.stringify(refusals));
});

// ---------- the other routes ----------

test('GET /:id: a per-address window, and the bundle fetched from GitHub is cached briefly (and refreshed when the app changes)', async () => {
    process.env.COST_IP_READ_PER_HOUR = '1000';
    const get = (ip) => quiet(async () => { const r = await realFetch(`${srv.base}/api/projects/${PUBLIC_ID}`, { headers: { 'x-forwarded-for': ip } }); const j = await r.json().catch(() => null); return { status: r.status, j }; });
    for (let i = 0; i < 4; i++) assert.equal((await get(freshIp())).status, 200);
    assert.equal(bundleFetches, 1);
    publicStamp = 's2';
    assert.equal((await get(freshIp())).status, 200);
    assert.equal(bundleFetches, 2);
    process.env.COST_IP_READ_PER_HOUR = '2';
    const out = []; for (let i = 0; i < 4; i++) out.push((await get('203.0.113.220')).status);
    assert.deepEqual(out, [200, 200, 429, 429]);
});

test('deploy preview: unauthenticated uploads have a size cap and a per-address window', async () => {
    process.env.COST_IP_HEAVY_PER_HOUR = '2';
    const prev = (bundle, ip) => quiet(async () => { const r = await realFetch(`${srv.base}/api/deploy/preview`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-forwarded-for': ip }, body: JSON.stringify({ bundle }) }); await r.text(); return r.status; });
    assert.equal(await prev('A'.repeat(30_000_001), freshIp()), 413);
    assert.notEqual(await prev('A'.repeat(20_000_000), freshIp()), 413);   // a 15 MB zip still previews
    const ip = '203.0.113.230';
    assert.deepEqual([await prev('QQ==', ip), await prev('QQ==', ip), await prev('QQ==', ip)].map((x) => x === 429), [false, false, true]);
});

test('register: minting anonymous rows is limited per address', async () => {
    process.env.COST_IP_REGISTER_PER_HOUR = '2';
    const reg = (ip) => quiet(async () => { const r = await realFetch(`${srv.base}/api/auth/register`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-forwarded-for': ip }, body: JSON.stringify({ userId: uid('mint') }) }); await r.text(); return r.status; });
    const out = []; for (let i = 0; i < 4; i++) out.push(await reg('203.0.113.240'));
    assert.deepEqual(out.map((x) => x === 429), [false, false, true, true]);
    assert.notEqual(await reg('203.0.113.241'), 429);
});

test('revert and the other money routes keep no anonymous-id exemption in enforce mode', async () => {
    process.env.GENERATE_AUTH_MODE = 'enforce';
    const r = await post('/p-ok/revert/abcdef1', { userId: uid('anon') });
    assert.equal(r.status, 401);
});

test('REFERENCE IMAGE: real phone photos build (8 MB and 18 MB files as base64); only a body over the hard cap is a plain 413 before anything is spent', async () => {
    const b64 = (fileBytes) => 'a'.repeat(Math.ceil(fileBytes / 3) * 4);
    assert.equal((await gen(uid(), {}, { referenceImage: b64(8 * 1024 * 1024) })).status, 200);    // 12 MP JPEG at the heavy end: about 11 MB of text
    assert.equal((await gen(uid(), {}, { referenceImage: b64(18 * 1024 * 1024) })).status, 200);   // 50 MP HEIC / JPEG: about 25 MB of text
    assert.equal(workerCalls, 2);
    const big = await gen(uid(), {}, { referenceImage: 'a'.repeat(28_000_001) });
    assert.equal(big.status, 413); assert.equal(workerCalls, 2);
});

test('defaults: the address windows only REPORT, but the per-person hourly cap that always existed is still enforced', async () => {
    delete process.env.COST_GUARD_MODE; process.env.COST_USER_GENERATE_PER_HOUR = '2'; process.env.COST_IP_BUILDS_PER_HOUR = '1';
    const u = uid();
    const out = [];
    for (let i = 0; i < 4; i++) out.push((await gen(u, { ...bearer(u), 'x-forwarded-for': `203.0.113.${100 + i}` }, {})).status);
    assert.deepEqual(out, [200, 200, 429, 429]);      // the person's cap refuses; the address window (1 an hour) refused nothing
    process.env.COST_USER_MODE = 'report';
    assert.equal((await gen(u, bearer(u))).status, 200);
});

// ---------- round 3 ----------

test('KILL SWITCH scope: reads, sign-up and viewing keep working while it is on; only what spends is paused (generate, plan, ideas, retry, tweak, fork, apk, save, deploy preview)', async () => {
    process.env.VIBEBUILD_KILL_SWITCH = 'on';
    const get = async (path) => (await quiet(() => realFetch(`${srv.base}/api/projects${path}`, { headers: { 'x-forwarded-for': freshIp() } }))).status;
    assert.equal(await get(`/${PUBLIC_ID}`), 200);
    assert.notEqual(await get(`/${PUBLIC_ID}/files`), 503);
    assert.notEqual(await get(`/${PUBLIC_ID}/versions`), 503);
    const reg = await quiet(() => realFetch(`${srv.base}/api/auth/register`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-forwarded-for': freshIp() }, body: JSON.stringify({ userId: uid('signup') }) }));
    assert.notEqual(reg.status, 503); await reg.text();
    for (const [path, body] of [['/generate', { prompt: 'a habit tracker with streaks', userId: uid(), stream: false }], ['/plan', { prompt: 'a todo app' }], ['/suggest-ideas', {}],
        ['/p-ok/tweak', { userId: 'u', tweakDescription: 'x' }], ['/p-fail/retry', { userId: 'u' }], ['/p-ok/export-apk', { userId: 'u' }], ['/p-ok/fork', { userId: 'u' }], ['/save', { title: 't', bundle: 'QQ==', creatorId: 'u' }]]) {
        const r = await post(path, body);
        if (path === '/suggest-ideas') assert.equal(r.status, 200); // answered with the built-in ideas, nothing spent
        else assert.equal(r.status, 503, path);
    }
    const prev = await quiet(() => realFetch(`${srv.base}/api/deploy/preview`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-forwarded-for': freshIp() }, body: JSON.stringify({ bundle: 'QQ==' }) }));
    assert.equal(prev.status, 503); await prev.text();
    assert.equal(modelCalls, 0);
});

test('token-less /plan has a cap in the DEFAULT config (report modes, nothing set): 20 an hour per address, as before', async () => {
    delete process.env.COST_GUARD_MODE; delete process.env.COST_ESTABLISHED_RESERVE;
    const h = { 'x-forwarded-for': '203.0.113.150' };
    const out = [];
    for (let i = 0; i < 25; i++) out.push((await post('/plan', { prompt: 'a todo app', userId: uid('minted') }, h)).status);
    assert.equal(out.filter((x) => x === 200).length, 20); assert.equal(out.filter((x) => x === 429).length, 5);
    assert.equal(modelCalls, 20);
});

test('SAVE: a third party naming a victim\'s public creator id cannot use up the victim\'s window (windows follow the proved identity or the address)', async () => {
    process.env.COST_USER_SAVE_PER_HOUR = '5'; process.env.COST_IP_HEAVY_PER_HOUR = '1000';   // GENERATE_AUTH_MODE unset: /save does not prove creatorId
    const victim = uid('victim');
    const attacker = [];
    for (let i = 0; i < 12; i++) attacker.push((await post('/save', { title: 't', bundle: 'QQ==', creatorId: victim }, { 'x-forwarded-for': '203.0.113.88' })).status);
    assert.ok(attacker.slice(0, 5).every((x) => x !== 429)); assert.equal(attacker[11], 429);     // the attacker's own ADDRESS is limited
    const mine = [];
    for (let i = 0; i < 5; i++) mine.push((await post('/save', { title: 't', bundle: 'QQ==', creatorId: victim }, { ...bearer(victim), 'x-forwarded-for': '203.0.113.89' })).status);
    assert.ok(mine.every((x) => x !== 429), mine.join(','));                                     // the victim, from another address, is untouched
});

test('SHARED NETWORK (end to end): established people behind one address are not limited as one; fresh accounts from one address still are', async () => {
    process.env.GENERATE_AUTH_MODE = 'enforce'; process.env.COST_IP_BUILDS_PER_HOUR = '2'; process.env.COST_IP_LOOKUP_PER_HOUR = '1000';
    const ip = { 'x-forwarded-for': '198.51.100.140' };
    const est = [];
    for (let i = 0; i < 6; i++) { const u = uid('est'); est.push((await gen(u, { authorization: `Bearer old-${u}`, ...ip })).status); }
    assert.ok(est.every((x) => x === 200), est.join(','));
    const fresh = [];
    for (let i = 0; i < 5; i++) { const u = uid('fresh'); fresh.push((await gen(u, { ...bearer(u), 'x-forwarded-for': '198.51.100.141' })).status); }
    assert.deepEqual(fresh, [200, 200, 429, 429, 429]);
});

test('every covered route puts the address window before the sign-in lookup (junk tokens on retry, tweak, apk, fork, revert, save cost no lookups past the window)', async () => {
    process.env.GENERATE_AUTH_MODE = 'enforce'; process.env.COST_IP_LOOKUP_PER_HOUR = '10';
    const h = (i) => ({ 'x-forwarded-for': '203.0.113.250', authorization: `Bearer junk-${i}` });
    for (const [path, body] of [['/p-ok/tweak', { userId: 'u', tweakDescription: 'x' }], ['/p-fail/retry', { userId: 'u' }], ['/p-ok/export-apk', { userId: 'u' }], ['/p-ok/fork', { userId: 'u' }], ['/p-ok/revert/abcdef1', { userId: 'u' }], ['/save', { title: 't', bundle: 'QQ==', creatorId: 'u' }]]) {
        getUserCalls = 0; costGuard.reset();
        for (let i = 0; i < 25; i++) await post(path, body, h(i));
        assert.equal(getUserCalls, 10, path);
    }
});

// ---------- a timed-out dispatch may be a running build ----------

test('NO REFUND after a TIMEOUT: the worker may have accepted the job, so the slot, the row and the booking stay; a REFUSED connection is refunded', async () => {
    process.env.VIBEBUILD_BUDGET_MODE = 'enforce'; process.env.VIBEBUILD_DAILY_BUDGET_USD = '0.10'; process.env.COST_USER_GENERATE_PER_HOUR = '1';
    const a = uid();
    workerThrow = () => Object.assign(new Error('The operation was aborted due to timeout'), { name: 'TimeoutError' });
    await gen(a, {}, { stream: true });
    workerThrow = null;
    assert.equal(usage.filter((r) => r.user_id === a).length, 1, 'the daily row stays');
    assert.equal((await gen(a, {}, { stream: true })).status, 429, 'the hourly slot stays');
    assert.equal((await gen(uid(), {}, { stream: true })).status, 429, 'and so does the booking (one build of budget)');
    costGuard.reset(); usage.length = 0;
    const b = uid();
    workerThrow = () => Object.assign(new TypeError('fetch failed'), { cause: Object.assign(new Error('connect ECONNREFUSED'), { code: 'ECONNREFUSED' }) });
    await gen(b, {}, { stream: true });
    workerThrow = null;
    assert.equal(usage.filter((r) => r.user_id === b).length, 0);
    assert.equal((await gen(b, {}, { stream: true })).status, 200);
});

test('retry: a dispatch that timed out is not refunded, one that was refused is', async () => {
    process.env.GENERATE_AUTH_MODE = 'enforce'; process.env.VIBEBUILD_BUDGET_MODE = 'enforce'; process.env.VIBEBUILD_DAILY_BUDGET_USD = '0.10';
    const u = uid(); projectOwner = u;
    workerThrow = () => Object.assign(new Error('timeout'), { name: 'TimeoutError' });
    assert.equal((await post('/p-fail/retry', { userId: u }, bearer(u))).status, 200);
    await new Promise((r) => setTimeout(r, 3600));       // three attempts with their back-off
    workerThrow = null;
    const second = await post('/p-fail/retry', { userId: u }, bearer(u));
    assert.equal(second.status, 429); assert.equal(second.json.code, 'daily_capacity');   // the booking is still held
});

// ---------- the sign-in service saying "not now" ----------

test('a Supabase rate limit (429) on the sign-in lookup is a retryable 503, not "sign in again"', async () => {
    process.env.GENERATE_AUTH_MODE = 'enforce';
    const r = await gen('u1', { authorization: 'Bearer rate-u1' });
    assert.equal(r.status, 503); assert.equal(r.json.code, 'auth_unavailable'); assert.equal(r.headers.get('retry-after'), '5');
});

// ---------- round 4 ----------

test('S4: a worker 502/504/500 (a gateway timeout or a crash may mean the job is running) is NOT refunded; a 503, 429 or 4xx refusal is', async () => {
    process.env.VIBEBUILD_BUDGET_MODE = 'enforce'; process.env.VIBEBUILD_DAILY_BUDGET_USD = '0.10'; process.env.COST_USER_GENERATE_PER_HOUR = '100';
    for (const status of [504, 502, 500]) {
        costGuard.reset(); usage.length = 0;
        const u = uid(); workerStatus = status;
        await gen(u, {}, { stream: true });                       // plain dispatch (no retry), worker answers with the status
        workerStatus = 200;
        assert.equal((await gen(uid(), {}, { stream: true })).status, 429, `${status} must keep its booking`);
    }
    for (const status of [503, 429, 400]) {
        costGuard.reset(); usage.length = 0;
        const u = uid(); workerStatus = status;
        await gen(u, {}, { stream: true });
        workerStatus = 200;
        assert.equal((await gen(uid(), {}, { stream: true })).status, 200, `${status} is a refusal and is refunded`);
    }
});

test('S3: anonymous Telegram chats cannot exhaust the pool linked Telegram users build from', async () => {
    process.env.VIBEBUILD_BUDGET_MODE = 'enforce'; process.env.VIBEBUILD_DAILY_BUDGET_USD = '1'; process.env.COST_BOT_ANON_SHARE = '0.2'; process.env.COST_BOT_SHARE = '0.3';
    const sign = (id) => ({ 'x-internal-auth': signInternalAuth(internalKey(), id) });
    const anon = []; for (let i = 0; i < 6; i++) { const id = uid('tg_'); anon.push((await gen(id, sign(id))).status); }
    assert.equal(anon.filter((x) => x === 200).length, 2);        // 20% of 1 USD at 0.10
    const linked = []; for (let i = 0; i < 5; i++) { const id = uid('acct'); linked.push((await gen(id, sign(id))).status); }
    assert.equal(linked.filter((x) => x === 200).length, 3);      // the linked pool (30%) is untouched by the anonymous chats
    delete process.env.COST_BOT_ANON_SHARE; delete process.env.COST_BOT_SHARE;
});

test('S6: revert has a per-person window, an address window and a small booking', async () => {
    process.env.GENERATE_AUTH_MODE = 'enforce'; process.env.COST_USER_REVERT_PER_HOUR = '2'; process.env.COST_IP_LOOKUP_PER_HOUR = '1000';
    const u = uid(); projectOwner = u;
    const out = [];
    for (let i = 0; i < 4; i++) out.push((await post('/p-ok/revert/abcdef1', { userId: u }, { ...bearer(u), 'x-forwarded-for': `203.0.113.${160 + i}` })).status);
    assert.equal(out.filter((x) => x === 429).length, 2);
    process.env.VIBEBUILD_BUDGET_MODE = 'enforce'; process.env.VIBEBUILD_DAILY_BUDGET_USD = '0'; costGuard.reset();
    assert.equal((await post('/p-ok/revert/abcdef1', { userId: u }, bearer(u))).status, 429);   // booked: a zero budget refuses it
});

test('S5 (end to end): a hung dispatch keeps its booking only until the existing cleanup sweep gives it back', async () => {
    process.env.VIBEBUILD_BUDGET_MODE = 'enforce'; process.env.VIBEBUILD_DAILY_BUDGET_USD = '0.10';
    const u = uid();
    workerThrow = () => Object.assign(new Error('timeout'), { name: 'TimeoutError' });
    await gen(u, {}, { stream: true });                       // the worker hangs: not refunded, the build is 'building'
    workerThrow = null;
    assert.equal((await gen(uid(), {}, { stream: true })).status, 429);
    const store = costGuard._store();
    assert.equal(store.holds.size, 1);
    for (const [id, h] of store.holds) { h.at -= 30 * 60_000; store.projects.set(id, { status: 'building' }); }
    const r = await quiet(() => realFetch(`${srv.base}/api/projects/api/admin/cleanup-stuck-builds`, { method: 'POST', headers: { 'x-admin-secret': process.env.WORKER_SECRET } }));
    await r.text();
    await new Promise((res) => setTimeout(res, 100));
    assert.equal(store.holds.size, 0);
    assert.equal((await gen(uid(), {}, { stream: true })).status, 200);   // the booking came back
});
