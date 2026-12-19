// When the build server cannot take a job (all slots busy, down behind its HTTPS proxy, or unreachable) the build fails clearly, never
// sits in "building", and nothing reserved or counted for it is kept. When it MAY have taken the job, everything stays.
import '../helpers/env.mjs';
import test, { before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import { listen } from '../helpers/http.mjs';
import { stubSupabase, eqOf } from '../helpers/supabaseStub.mjs';
const { supabase } = await import('../../config/database.js');

const usage = []; let seq = 0; let deletes = 0; const projects = new Map(); let owner = 'nobody';
stubSupabase(supabase, (q) => {
    if (q.table === 'subscription_usage') {
        if (q.op === 'insert') { const r = { id: ++seq, ...q.payload }; usage.push(r); return { data: { id: r.id }, error: null }; }
        if (q.op === 'delete') { deletes++; const i = usage.findIndex((r) => r.id === eqOf(q, 'id')); if (i >= 0) usage.splice(i, 1); return { data: null, error: null }; }
        const mine = usage.filter((r) => r.user_id === eqOf(q, 'user_id') && r.action_type === eqOf(q, 'action_type'));
        return { data: mine.map((r) => ({ id: r.id })), count: mine.length, error: null };
    }
    if (q.table === 'projects') {
        if (q.op === 'insert') { projects.set(q.payload.id, { ...q.payload, created_at: new Date().toISOString() }); return { data: { id: q.payload.id }, error: null }; }
        const row = projects.get(eqOf(q, 'id'));
        if (q.op === 'update') { if (row) Object.assign(row, q.payload); return { data: row ? [{ id: row.id }] : [], error: null }; }
        if (q.single) return row ? { data: { ...row }, error: null } : { data: null, error: { code: 'PGRST116' } };
        return { data: [], error: null };
    }
    if (q.single) return { data: null, error: { code: 'PGRST116' } };
    return { data: [], error: null, count: 0 };
});
supabase.auth.getUser = async (t) => ({ data: { user: { id: String(t).slice(4), created_at: new Date().toISOString() } }, error: null });
const { default: router } = await import('../../routes/projects.routes.js');
const { costGuard } = await import('../../lib/costGuard.js');

const BUSY = () => new Response(JSON.stringify({ error: 'Worker busy.' }), { status: 429, headers: { 'content-type': 'application/json' } });
const GATEWAY = () => new Response('', { status: 502 }); // what the proxy in front of the worker sends when it gets no answer
const OK = () => new Response('{"ok":true}', { status: 200, headers: { 'content-type': 'application/json' } });
const netError = (code) => () => { throw Object.assign(new TypeError('fetch failed'), { cause: Object.assign(new Error(code), { code }) }); };
const TIMEOUT = () => { throw Object.assign(new Error('timeout'), { name: 'TimeoutError' }); };
const SSE = () => new Response('data: {"type":"result","success":true,"bundle":"QUJD"}\n\n', { status: 200 });

let job, health, healthCalls, srv; const realFetch = globalThis.fetch;
before(async () => {
    globalThis.fetch = async (url, o = {}) => {
        const u = new URL(String(url));
        if (u.hostname === '127.0.0.1') return realFetch(url, o);
        if (u.pathname === '/health') { healthCalls++; return health(); }
        if (u.pathname === '/generate' || u.pathname === '/tweak') return job();
        return OK();
    };
    const app = express(); app.set('trust proxy', true); app.use(express.json()); app.locals.proxyAdmin = { configured: false }; app.use('/api/projects', router);
    srv = await listen(app);
});
after(async () => { globalThis.fetch = realFetch; await srv.close(); });
beforeEach(() => {
    usage.length = 0; projects.clear(); costGuard.reset(); job = OK; health = OK; healthCalls = 0;
    // one build an hour per person and one build of budget a day: anything kept shows up as a refusal of the next build
    Object.assign(process.env, { COST_GUARD_MODE: 'enforce', COST_USER_GENERATE_PER_HOUR: '1', COST_USER_TWEAK_PER_HOUR: '1', VIBEBUILD_BUDGET_MODE: 'enforce', VIBEBUILD_DAILY_BUDGET_USD: '0.10', COST_ESTABLISHED_RESERVE: '0', COST_NEW_RESERVE: '0', COST_IP_DAILY_SHARE: '0.5' });
});

const quiet = async (fn) => { const o = [console.log, console.warn, console.error]; console.log = console.warn = console.error = () => {}; try { return await fn(); } finally { [console.log, console.warn, console.error] = o; } };
let n = 0; const uid = () => `wu-user-${++n}`;
const call = (method, path, body, user) => quiet(async () => {
    const r = await realFetch(`${srv.base}/api/projects${path}`, { method, headers: { 'content-type': 'application/json', 'x-forwarded-for': `10.9.${++n % 250}.7`, ...(user && { authorization: `Bearer tok-${user}` }) }, ...(body && { body: JSON.stringify(body) }) });
    const text = await r.text(); let json = null; try { json = JSON.parse(text); } catch { /* SSE */ }
    return { status: r.status, json, events: text.split('\n').filter((l) => l.startsWith('data: ')).map((l) => JSON.parse(l.slice(6))) };
});
const gen = (u, extra = {}) => call('POST', '/generate', { prompt: 'a habit tracker with streaks', userId: u, stream: false, ...extra }, u);
const errorOf = (r) => r.events.find((e) => e.type === 'error');
const rows = (u, action = 'generation') => usage.filter((x) => x.user_id === u && x.action_type === action).length;
const until = async (fn) => { for (let i = 0; i < 400 && !fn(); i++) await new Promise((r) => setTimeout(r, 20)); assert.ok(fn(), 'timed out'); };

/** The build failed clearly and cost nothing: the project is failed (not building), the day is not counted, and the same person can build at once. */
async function assertNotTaken(u, r) {
    const event = errorOf(r);
    assert.equal(event?.systemBusy, true, 'the apps show their translated "busy" text for systemBusy');
    assert.match(event.error, /try again/i);
    assert.equal(projects.get(event.projectId).status, 'failed', 'already failed when the client is told');
    assert.equal(rows(u), 0, 'the daily count is given back');
    const progress = await call('GET', `/${event.projectId}/progress`);
    assert.equal(progress.json.status, 'failed'); assert.equal(progress.json.systemBusy, true); assert.match(progress.json.error, /try again/i);
    job = OK; health = OK;
    const next = await gen(u);
    assert.equal(next.status, 200); assert.equal(errorOf(next), undefined, 'the hourly slot and the budget were given back');
}

for (const stream of [false, true]) {
    test(`new build, all slots busy (429), stream:${stream}: fails clearly, nothing kept`, async () => {
        const u = uid(); job = BUSY;
        await assertNotTaken(u, await gen(u, { stream }));
        assert.equal(healthCalls, 0);
    });
    test(`new build, connection refused, stream:${stream}: fails clearly, nothing kept`, async () => {
        const u = uid(); job = netError('ECONNREFUSED');
        await assertNotTaken(u, await gen(u, { stream }));
    });
    test(`new build, worker down behind the proxy (502 everywhere), stream:${stream}: fails clearly, nothing kept`, async () => {
        const u = uid(); job = GATEWAY; health = GATEWAY;
        await assertNotTaken(u, await gen(u, { stream }));
        assert.equal(healthCalls, 1);
    });
}

test('new build, the whole build server unreachable (connect timeout): nothing kept', async () => {
    const u = uid(); job = netError('UND_ERR_CONNECT_TIMEOUT');
    await assertNotTaken(u, await gen(u));
});

for (const [name, setup] of [
    ['502 while the worker still answers', () => { job = GATEWAY; }],
    ['502 and the worker cannot be asked (health times out)', () => { job = GATEWAY; health = TIMEOUT; }],
    ['a timed-out attempt followed by 502s', () => { let i = 0; job = () => (i++ === 0 ? TIMEOUT() : GATEWAY()); health = GATEWAY; }],
    ['a timed-out attempt followed by refused connections', () => { let i = 0; job = () => (i++ === 0 ? TIMEOUT() : netError('ECONNREFUSED')()); }],
]) {
    test(`new build, ${name}: it may be running, so it stays counted`, async () => {
        const u = uid(); setup();
        const r = await gen(u);
        assert.equal(errorOf(r).systemBusy, undefined);
        assert.equal(projects.get(r.events.find((e) => e.type === 'queued').projectId).status, 'failed');
        assert.equal(rows(u), 1);
        job = OK; health = OK;
        assert.equal((await gen(u)).status, 429);
    });
}

const failedProject = (u, extra = {}) => { const id = `00000000-0000-4000-8000-${String(++n).padStart(12, '0')}`; projects.set(id, { id, creator_id: u, status: 'failed', initial_prompt: 'a habit tracker', created_at: new Date().toISOString(), ...extra }); return id; };

for (const [name, setup] of [['busy (429)', () => { job = BUSY; }], ['connection refused', () => { job = netError('ECONNREFUSED'); }], ['down behind the proxy (502)', () => { job = GATEWAY; health = GATEWAY; }]]) {
    test(`retry, worker ${name}: the project does not stay building, says why, and the booking is returned`, async () => {
        const u = uid(); setup(); const id = failedProject(u);
        assert.equal((await call('POST', `/${id}/retry`, { userId: u }, u)).status, 200);
        await quiet(() => until(() => projects.get(id).status === 'failed'));
        const progress = await call('GET', `/${id}/progress`);
        assert.equal(progress.json.systemBusy, true); assert.match(progress.json.error, /try again/i);
        job = OK; health = OK;
        assert.equal((await call('POST', `/${id}/retry`, { userId: u }, u)).status, 200, 'not refused for budget');
        const again = await call('GET', `/${id}/progress`);
        assert.equal(again.json.status, 'building'); assert.equal(again.json.systemBusy, undefined, 'the old reason is gone');
    });
}

const tweakable = (u) => failedProject(u, { status: 'ready', title: 'T', bundle: 'QUJD', github_repo: 'app-1' });
const tweak = (u, id, words = 'make it blue') => call('POST', `/${id}/tweak`, { userId: u, tweakDescription: words }, u);

for (const [name, setup] of [['busy (429)', () => { job = BUSY; }], ['connection refused', () => { job = netError('ECONNREFUSED'); }], ['down behind the proxy (502)', () => { job = GATEWAY; health = GATEWAY; }]]) {
    test(`change, worker ${name}: not counted against the app, booking returned, clear message`, async () => {
        const u = uid(); const id = tweakable(u); setup();
        const r = await tweak(u, id);
        assert.equal(errorOf(r).systemBusy, true); assert.match(errorOf(r).error, /try again/i);
        assert.equal(rows(u, 'tweak'), 0);
        job = SSE; health = OK;
        const next = await tweak(u, id);
        assert.equal(next.status, 200); assert.ok(next.events.some((e) => e.type === 'result'), 'the same change goes through at once');
        assert.equal(rows(u, 'tweak'), 1);
    });
}

for (const [name, setup] of [['502 while the worker still answers', () => { job = GATEWAY; }], ['a timeout', () => { job = TIMEOUT; }]]) {
    test(`change, ${name}: it may be running, so it stays counted`, async () => {
        const u = uid(); const id = tweakable(u); setup();
        await tweak(u, id);
        assert.equal(rows(u, 'tweak'), 1);
        job = SSE;
        assert.equal((await tweak(u, id, 'make it green')).status, 429);
    });
}

// #483, owner 19 Dec: a change that failed and committed nothing is given back once; our spend (cost guard, budget) is not.
const failed = (committed, times = 1) => () => new Response(Array.from({ length: times }, () => `data: ${JSON.stringify({ type: 'error', error: 'This change took too long and was not made.', ...(committed !== undefined && { committed }) })}\n\n`).join(''), { status: 200 });
test('change failed on the worker, nothing committed: the change is given back, the spend is not', async () => {
    const u = uid(); const id = tweakable(u); job = failed(false);
    const r = await tweak(u, id);
    assert.match(errorOf(r).error, /too long/);
    assert.equal(rows(u, 'tweak'), 0, 'not counted against the person');
    job = SSE;
    assert.equal((await tweak(u, id, 'make it green')).status, 429, 'the hourly cost booking stays: only the allowance was given back');
});
for (const [name, committed] of [['committed before failing', true], ['an older worker that does not say', undefined]]) {
    test(`change failed on the worker, ${name}: stays counted`, async () => {
        const u = uid(); const id = tweakable(u); job = failed(committed);
        await tweak(u, id);
        assert.equal(rows(u, 'tweak'), 1);
    });
}
test('a change that fails twice in one stream is given back exactly once, and never more than was counted', async () => {
    process.env.COST_USER_TWEAK_PER_HOUR = '10';
    const u = uid(); const id = tweakable(u);
    usage.push({ id: ++seq, user_id: u, action_type: 'tweak' }); // an earlier change that went through
    job = failed(false, 2); deletes = 0;
    await tweak(u, id);
    assert.equal(deletes, 1, 'one give-back for the request');
    assert.equal(rows(u, 'tweak'), 1, 'the earlier change still counts');
    job = failed(false); deletes = 0;
    await tweak(u, id, 'make it green');
    assert.equal(deletes, 1);
    assert.equal(rows(u, 'tweak'), 1, 'each failed request gives back only its own change');
});
