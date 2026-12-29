import '../helpers/env.mjs';
import test, { before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import { listen } from '../helpers/http.mjs';
import { stubSupabase } from '../helpers/supabaseStub.mjs';
process.env.APP_EVENTS_TEST = '1';
const { supabase } = await import('../../config/database.js');

// A finished change: saving the row and updating the live addresses run together (not one after another), the time of each step is
// logged as tweak_timing, and with BEST_DEFAULT_ENABLED the worker is told to use the best default. Fake database, worker and deploy server.
const PID = '01234567-89ab-cdef-0123-456789abcdef';
const SLOW = 150; // each database write and each deploy takes this long
let events = []; let deploys = []; let tweakBodies = [];
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
stubSupabase(supabase, async (q) => {
    if (q.table === 'app_events') { if (q.op === 'insert') events.push(q.payload); return { data: [], error: null }; }
    if (q.table === 'users') return { data: { email: 'owner@example.com' }, error: null };
    if (q.table === 'subscription_usage' && q.op === 'insert') return { data: { id: 'u' }, error: null };
    if (q.table === 'projects' && q.op === 'update') { await wait(SLOW); return { data: [{ id: PID }], error: null }; }
    if (q.table === 'projects' && q.single) return { data: { id: PID, title: 'T', creator_id: 'owner', bundle: 'QUJD', github_repo: 'app-1', preview_url: 'https://prev-abc.vibebuild.cc', published_url: 'https://mine.vibebuild.cc' }, error: null };
    return q.single ? { data: null, error: { code: 'PGRST116' } } : { data: [], error: null, count: 0 };
});
supabase.auth.getUser = async (t) => (String(t).startsWith('tok-') ? { data: { user: { id: String(t).slice(4) } }, error: null } : { data: { user: null }, error: { message: 'bad token' } });
const { default: router, changeTiming } = await import('../../routes/projects.routes.js');

const realFetch = globalThis.fetch; let srv;
const STEPS = [[0, { type: 'status', phase: 'generate', message: 'Preparing project' }], [40, { type: 'status', stage: 'generating' }], [120, { type: 'status', stage: 'checking' }], [60, { type: 'status', stage: 'repairing' }], [60, { type: 'status', stage: 'checking' }], [30, { type: 'status', phase: 'package', message: 'Saving changes' }], [50, { type: 'result', success: true, bundle: 'QkJC', commitSha: 'abc1234' }]];
before(async () => {
    globalThis.fetch = async (url, opts = {}) => {
        const u = new URL(String(url));
        if (u.hostname === '127.0.0.1') return realFetch(url, opts);
        if (u.pathname === '/deploy') { const t0 = Date.now(); await wait(SLOW); deploys.push({ sub: JSON.parse(opts.body).subdomain, t0 }); return new Response('{}', { status: 200 }); }
        if (u.pathname !== '/tweak') return new Response('{}', { status: 200 });
        tweakBodies.push(JSON.parse(opts.body));
        const enc = new TextEncoder();
        const stream = new ReadableStream({ async start(c) { for (const [ms, e] of STEPS) { await wait(ms); c.enqueue(enc.encode(`data: ${JSON.stringify(e)}\n\n`)); } c.close(); } });
        return new Response(stream, { status: 200 });
    };
    const app = express(); app.set('trust proxy', true); app.use(express.json()); app.locals.proxyAdmin = { configured: false }; app.use('/api/projects', router);
    srv = await listen(app);
});
after(async () => { globalThis.fetch = realFetch; await srv.close(); });
const log = console.log, warn = console.warn, error = console.error;
beforeEach(() => { events = []; deploys = []; tweakBodies = []; delete process.env.BEST_DEFAULT_ENABLED; console.log = console.warn = console.error = () => {}; });
test.afterEach(() => { Object.assign(console, { log, warn, error }); });

async function tweak(words) {
    const r = await realFetch(`${srv.base}/api/projects/${PID}/tweak`, { method: 'POST', headers: { 'content-type': 'application/json', authorization: 'Bearer tok-owner' }, body: JSON.stringify({ userId: 'owner', tweakDescription: words }) });
    const text = await r.text();
    return text.split('\n').filter((l) => l.startsWith('data: ')).map((l) => JSON.parse(l.slice(6)));
}
const named = (n) => events.filter((e) => e.event === n);
const until = async (fn) => { for (let i = 0; i < 100 && !fn(); i++) await wait(20); assert.ok(fn(), 'timed out'); };

test('both live addresses and the row are updated together, and the person still gets the result after all of them', async () => {
    const out = await tweak('make it blue');
    assert.ok(out.find((e) => e.type === 'result'), 'a result');
    assert.deepEqual(deploys.map((d) => d.sub).sort(), ['mine', 'prev-abc']);
    assert.ok(Math.abs(deploys[0].t0 - deploys[1].t0) < SLOW / 2, 'the two deploys start together, not one after the other');
    await until(() => named('tweak_timing').length === 1);
    const t = named('tweak_timing')[0].props;
    // after the worker's result: one round of (row save || deploys), not row save + deploy + deploy
    assert.ok(t.ms_after >= SLOW && t.ms_after < SLOW * 2.5, `ms_after ${t.ms_after}`);
    assert.equal(named('tweak_ready').length, 1, 'tweak_ready is still sent as before');
});

test('tweak_timing splits the change into the worker\'s steps', async () => {
    await tweak('make it green');
    await until(() => named('tweak_timing').length === 1);
    const t = named('tweak_timing')[0].props;
    for (const k of ['ms_dispatch', 'ms_prepare', 'ms_generating', 'ms_checking', 'ms_repairing', 'ms_saving', 'ms_after']) assert.equal(typeof t[k], 'number', k);
    assert.ok(t.ms_checking >= 80 && t.ms_checking < 150, `two checks (60 + 30) counted together: ${t.ms_checking}`);
    assert.ok(t.ms_generating >= 100 && t.ms_generating < 250, `${t.ms_generating}`);
    assert.equal(t.repaired, true);
});

test('changeTiming: pure split of the marks', () => {
    const t = changeTiming({ startedAt: 0, acceptedAt: 100, marks: [{ key: 'prepare', at: 150 }, { key: 'generating', at: 1150 }, { key: 'checking', at: 31150 }, { key: 'saving', at: 33150 }], resultAt: 35150, deliveredAt: 36150 });
    assert.deepEqual(t, { ms_dispatch: 100, ms_prepare: 1050, ms_generating: 30000, ms_checking: 2000, ms_saving: 2000, ms_after: 1000 });
    assert.deepEqual(changeTiming({ startedAt: 0 }), {});
});

test('best default: off sends nothing new; on tells the worker on a change', async () => {
    await tweak('fix it');
    assert.equal('bestDefault' in tweakBodies[0], false);
    process.env.BEST_DEFAULT_ENABLED = 'true';
    await tweak('fix it again');
    assert.equal(tweakBodies[1].bestDefault, true);
});
