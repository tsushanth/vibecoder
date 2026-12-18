import '../helpers/env.mjs';
import test, { before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import express from 'express';
import { listen } from '../helpers/http.mjs';
import { stubSupabase, eqOf } from '../helpers/supabaseStub.mjs';
const { supabase } = await import('../../config/database.js');

// A change keeps building when the phone's connection drops. The person sends the same words again: it must not be applied,
// or counted, twice.
const PID = '01234567-89ab-cdef-0123-456789abcdef';
const usage = [];
stubSupabase(supabase, (q) => {
    if (q.table === 'users') return { data: { email: 'owner@example.com' }, error: null };
    if (q.table === 'subscription_usage' && q.op === 'insert') { usage.push(q.payload); return { data: { id: 'u' }, error: null }; }
    if (q.table === 'projects' && q.single) return { data: { id: PID, title: 'T', creator_id: 'owner', bundle: 'QUJD', github_repo: 'app-1', preview_url: null, published_url: null }, error: null };
    return q.single ? { data: null, error: { code: 'PGRST116' } } : { data: [], error: null, count: 0 };
});
supabase.auth.getUser = async (t) => (String(t).startsWith('tok-') ? { data: { user: { id: String(t).slice(4) } }, error: null } : { data: { user: null }, error: { message: 'bad token' } });
const { default: router } = await import('../../routes/projects.routes.js');

const realFetch = globalThis.fetch; let srv; let builds = [];
before(async () => {
    globalThis.fetch = (url, opts = {}) => {
        const u = new URL(String(url));
        if (u.hostname === '127.0.0.1') return realFetch(url, opts);
        if (u.pathname !== '/tweak') return Promise.resolve(new Response('{}', { status: 200 }));
        let push;
        const stream = new ReadableStream({ start(c) { push = (e) => { c.enqueue(new TextEncoder().encode(`data: ${JSON.stringify(e)}\n\n`)); c.close(); }; } });
        builds.push({ words: JSON.parse(opts.body).tweakDescription, done: (n) => push({ type: 'result', success: true, bundle: `B${n}`, commitSha: 'abc1234' }), fail: () => push({ type: 'error', error: 'builder broke' }) });
        return Promise.resolve(new Response(stream, { status: 200 }));
    };
    const app = express(); app.set('trust proxy', true); app.use(express.json()); app.locals.proxyAdmin = { configured: false }; app.use('/api/projects', router);
    srv = await listen(app);
});
after(async () => { globalThis.fetch = realFetch; await srv.close(); });
const log = console.log, warn = console.warn, error = console.error;
beforeEach(() => { builds = []; usage.length = 0; console.log = console.warn = console.error = () => {}; });
test.afterEach(() => { Object.assign(console, { log, warn, error }); });

const until = async (fn) => { for (let i = 0; i < 200 && !fn(); i++) await new Promise((r) => setTimeout(r, 15)); assert.ok(fn(), 'timed out'); };
const pause = () => new Promise((r) => setTimeout(r, 80));
/** A request on its own connection, so it can be dropped the way a phone drops it. */
function tweak(words, token = 'tok-owner') {
    let text = ''; let req;
    const body = new Promise((resolve) => {
        req = http.request(`${srv.base}/api/projects/${PID}/tweak`, { method: 'POST', agent: false, headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` } }, (res) => {
            res.on('data', (d) => { text += d; }); res.on('end', () => resolve({ status: res.statusCode, events: text.split('\n').filter((l) => l.startsWith('data: ')).map((l) => JSON.parse(l.slice(6))) }));
            res.on('error', () => resolve(null));
        });
        req.on('error', () => resolve(null));
        req.end(JSON.stringify({ userId: 'owner', tweakDescription: words }));
    });
    return { body, drop: () => req.destroy() };
}
const bundleOf = (r) => r.events.find((e) => e.type === 'result')?.bundle;

test('the same words while the first is building: one build, one use, both get the result', async () => {
    const first = tweak('add dark mode one'); await until(() => builds.length === 1);
    first.drop(); await pause();
    const second = tweak('add dark mode one'); await pause();
    assert.equal(builds.length, 1);
    builds[0].done(1);
    assert.equal(bundleOf(await second.body), 'B1');
    assert.equal(usage.length, 1);
});

test('the connection dropped and the build finished anyway: the repeat gets that result, once', async () => {
    const first = tweak('add dark mode two'); await until(() => builds.length === 1);
    first.drop(); await pause();
    builds[0].done(1); await pause();
    assert.equal(bundleOf(await tweak('add dark mode two').body), 'B1');
    assert.deepEqual([builds.length, usage.length], [1, 1]);
    // that result has now been received: asking again is a new change
    const third = tweak('add dark mode two'); await until(() => builds.length === 2);
    builds[1].done(2);
    assert.equal(bundleOf(await third.body), 'B2');
    assert.equal(usage.length, 2);
});

test('a change that was received can be asked for again at once', async () => {
    const first = tweak('make it bigger'); await until(() => builds.length === 1); builds[0].done(1); await first.body;
    const second = tweak('make it bigger'); await until(() => builds.length === 2); builds[1].done(2);
    assert.equal(bundleOf(await second.body), 'B2');
});

test('a failed change can be retried, and a request waiting on it is told it failed', async () => {
    const first = tweak('break it'); await until(() => builds.length === 1);
    const waiting = tweak('break it'); await pause();
    builds[0].fail();
    await first.body;
    assert.deepEqual((await waiting.body).events, [{ type: 'error', error: 'Failed to apply tweak' }]);
    const retry = tweak('break it'); await until(() => builds.length === 2); builds[1].done(2);
    assert.equal(bundleOf(await retry.body), 'B2');
});

test('different words are separate changes, and someone else never gets a stored result', async () => {
    const a = tweak('blue'); const b = tweak('green'); await until(() => builds.length === 2);
    a.drop(); await pause(); builds.find((x) => x.words === 'blue').done(1); builds.find((x) => x.words === 'green').done(2);
    await b.body; await pause();
    assert.equal((await tweak('blue', 'tok-stranger').body).status, 403);
});
