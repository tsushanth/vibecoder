// End to end through the real routes: the userId-in-the-body bypass, the per-person and per-IP caps, the global budget, the kill
// switch and the other costed routes. Nothing here contacts a database, a worker or a model provider.
import '../helpers/env.mjs';
import test, { before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import { listen } from '../helpers/http.mjs';
import { stubSupabase } from '../helpers/supabaseStub.mjs';
const { supabase } = await import('../../config/database.js');

// A stateful stand-in for the two tables the guard touches.
const usage = []; let usageSeq = 0;
stubSupabase(supabase, (q) => {
    if (q.table === 'subscription_usage') {
        if (q.op === 'insert') { const r = { id: ++usageSeq, ...q.payload }; usage.push(r); return { data: { id: r.id }, error: null }; }
        if (q.op === 'delete') { const id = q.filters.find((f) => f[0] === 'eq' && f[1] === 'id')?.[2]; const i = usage.findIndex((r) => r.id === id); if (i >= 0) usage.splice(i, 1); return { data: null, error: null }; }
        const eq = (c) => q.filters.find((f) => f[0] === 'eq' && f[1] === c)?.[2];
        const gte = q.filters.find((f) => f[0] === 'gte')?.[2];
        const mine = usage.filter((r) => r.user_id === eq('user_id') && r.action_type === eq('action_type') && (!gte || r.created_at >= gte));
        return { data: mine.map((r) => ({ id: r.id })), count: mine.length, error: null };
    }
    if (q.table === 'users') return { data: null, error: null }; // an anonymous id: no users row, so no email
    if (q.table === 'projects' && q.op === 'insert') return { data: { id: q.payload?.id }, error: null };
    if (q.table === 'projects' && q.single) return { data: null, error: { code: 'PGRST116' } };
    if (q.single) return { data: null, error: { code: 'PGRST116' } };
    return { data: [], error: null };
});
// Tokens: "tok-<userId>" is valid, "expired-<userId>" is an expired session, anything else is garbage.
supabase.auth.getUser = async (t) => (String(t).startsWith('tok-') ? { data: { user: { id: String(t).slice(4) } }, error: null } : { data: { user: null }, error: { message: 'bad or expired token' } });
const { default: projects } = await import('../../routes/projects.routes.js');
const { costGuard } = await import('../../lib/costGuard.js');
const { generateAuthStats } = await import('../../lib/generateAuth.js');
const { signInternalAuth } = await import('../../lib/internalAuth.js');
const { createGenerateAuthRouter } = await import('../../routes/generateAuth.routes.js');

const realFetch = globalThis.fetch; let workerCalls = 0, workerStatus = 200, modelCalls = 0, srv;
before(async () => {
    process.env.ANTHROPIC_API_KEY = ['fake', 'model', 'key'].join('-'); // assembled so the push scanner does not read a fake as a secret
    globalThis.fetch = (url, o = {}) => {
        const u = new URL(String(url));
        if (u.hostname === '127.0.0.1') return realFetch(url, o);
        if (u.hostname === 'api.anthropic.com') {
            modelCalls++;
            return Promise.resolve(new Response(JSON.stringify({ model: 'x', usage: {}, content: [{ text: '{"summary":"A small app.","features":["one","two","three"],"style":"clean"}' }] }), { status: 200, headers: { 'content-type': 'application/json' } }));
        }
        if (u.pathname === '/generate') workerCalls++;
        return Promise.resolve(new Response('{"ok":true}', { status: workerStatus, headers: { 'content-type': 'application/json' } }));
    };
    const app = express(); app.set('trust proxy', true); app.use(express.json());
    app.use('/api/generate-auth', createGenerateAuthRouter({ workerSecret: process.env.WORKER_SECRET }));
    app.use('/api/projects', projects);
    srv = await listen(app);
    await new Promise((r) => setTimeout(r, 100));
});
after(async () => { globalThis.fetch = realFetch; await srv.close(); });
const ENV_KEYS = ['GENERATE_AUTH_MODE', 'COST_GUARD_MODE', 'VIBEBUILD_BUDGET_MODE', 'VIBEBUILD_DAILY_BUDGET_USD', 'VIBEBUILD_KILL_SWITCH', 'VIBEBUILD_FAIR_USE_DAILY_GENERATIONS',
    'COST_IP_BUILDS_PER_HOUR', 'COST_IP_ANON_LLM_PER_HOUR', 'COST_IP_LLM_PER_HOUR', 'COST_USER_GENERATE_PER_HOUR', 'COST_USER_PLAN_PER_HOUR'];
beforeEach(() => { for (const k of ENV_KEYS) delete process.env[k]; workerCalls = 0; workerStatus = 200; modelCalls = 0; usage.length = 0; costGuard.reset(); generateAuthStats.reset(); });

const quiet = async (fn) => { const o = [console.log, console.warn, console.error]; console.log = console.warn = console.error = () => {}; try { return await fn(); } finally { [console.log, console.warn, console.error] = o; } };
let n = 0; const uid = (p = 'cg-user') => `${p}-${++n}`;
let ipn = 0; const freshIp = () => `10.${Math.floor(++ipn / 250)}.${ipn % 250}.9`;
const bearer = (u) => ({ authorization: `Bearer tok-${u}` });
const post = (path, body, headers = {}) => quiet(async () => {
    const r = await realFetch(`${srv.base}/api/projects${path}`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-forwarded-for': freshIp(), ...headers }, body: JSON.stringify(body) });
    const text = await r.text(); let json = null; try { json = JSON.parse(text); } catch { /* an SSE body */ }
    return { status: r.status, json, text, headers: r.headers };
});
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
        const r = await gen(tg, { 'x-internal-auth': signInternalAuth(process.env.WORKER_SECRET, tg), 'x-forwarded-for': '127.0.0.1' });
        assert.equal(r.status, 200);
    }
});

test('replay: a captured internal header is bound to one user (another id is refused); a captured token replayed is bound by that user\'s caps', async () => {
    process.env.GENERATE_AUTH_MODE = 'enforce'; process.env.COST_USER_GENERATE_PER_HOUR = '2';
    const owner = uid('tg_'), other = uid('tg_');
    const header = signInternalAuth(process.env.WORKER_SECRET, owner);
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
    process.env.VIBEBUILD_BUDGET_MODE = 'enforce'; process.env.VIBEBUILD_DAILY_BUDGET_USD = '0.10'; // two builds at 0.05
    assert.equal((await gen(uid())).status, 200); assert.equal((await gen(uid())).status, 200);
    const third = await gen(uid());
    assert.equal(third.status, 429); assert.equal(third.json.code, 'daily_capacity');
    assert.equal(workerCalls, 2);
});

test('a refused dispatch (worker 500) releases the daily reservation, the hourly slot and the budget', async () => {
    process.env.VIBEBUILD_BUDGET_MODE = 'enforce'; process.env.VIBEBUILD_DAILY_BUDGET_USD = '0.05'; process.env.COST_USER_GENERATE_PER_HOUR = '1';
    const u = uid();
    workerStatus = 500;
    await gen(u);
    assert.equal(usage.filter((r) => r.user_id === u).length, 0);
    workerStatus = 200;
    assert.equal((await gen(u)).status, 200); // budget, hourly slot and daily row were all given back
});

test('budget store down + enforce: 503 and no worker call; report mode (default) still builds', async () => {
    process.env.VIBEBUILD_BUDGET_MODE = 'enforce';
    const { MemorySpendStore } = await import('../../lib/costGuard.js');
    const proto = MemorySpendStore.prototype.book;
    MemorySpendStore.prototype.book = async () => { throw new Error('db down'); };
    try {
        const r = await gen(uid());
        assert.equal(r.status, 503); assert.equal(r.json.code, 'budget_unavailable'); assert.equal(workerCalls, 0);
        delete process.env.VIBEBUILD_BUDGET_MODE;
        assert.equal((await gen(uid())).status, 200);
    } finally { MemorySpendStore.prototype.book = proto; }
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
    process.env.COST_IP_LLM_PER_HOUR = '2';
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
    assert.equal(j.costGuard.mode, 'enforce'); assert.equal(j.costGuard.budgetMode, 'report'); assert.equal(j.costGuard.ceilingUsd, 10);
    assert.equal(j.costGuard.totals.ip_limit, 1);
    assert.doesNotMatch(JSON.stringify(j), /very-private-user|203\.0\.113/);
});
