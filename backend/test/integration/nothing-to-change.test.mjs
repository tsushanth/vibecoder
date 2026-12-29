import '../helpers/env.mjs';
process.env.APP_EVENTS_TEST = '1';
import test, { before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import { listen } from '../helpers/http.mjs';
import { stubSupabase, eqOf } from '../helpers/supabaseStub.mjs';
const { supabase } = await import('../../config/database.js');

// A change that needed none: said in words, not reported as a failure, and not counted against the app's changes.
const PID = '01234567-89ab-cdef-0123-456789abcdef';
let events = [], usage = [], owner = 'owner', n = 0;
stubSupabase(supabase, (q) => {
    if (q.table === 'app_events') { if (q.op === 'insert') events.push(q.payload); return { data: null, error: null }; }
    if (q.table === 'users') return { data: { email: 'owner@example.com' }, error: null };
    if (q.table === 'subscription_usage' && q.op === 'insert') { const row = { id: `u${++n}`, ...q.payload }; usage.push(row); return { data: row, error: null }; }
    if (q.table === 'subscription_usage' && q.op === 'delete') { usage = usage.filter((u) => u.id !== eqOf(q, 'id')); return { data: null, error: null }; }
    if (q.table === 'projects' && q.single) return { data: { id: PID, title: 'T', creator_id: owner, bundle: 'QUJD', github_repo: 'app-1', preview_url: null, published_url: null }, error: null };
    return q.single ? { data: null, error: { code: 'PGRST116' } } : { data: [], error: null, count: 0 };
});
supabase.auth.getUser = async (t) => (String(t).startsWith('tok-') ? { data: { user: { id: String(t).slice(4) } }, error: null } : { data: { user: null }, error: { message: 'bad token' } });
const { default: projects } = await import('../../routes/projects.routes.js');
const { appEvents } = await import('../../lib/appEventsInstance.js');

const realFetch = globalThis.fetch; let srv, sent, worker;
const sse = (e) => new Response(`data: ${JSON.stringify(e)}\n\n`, { status: 200, headers: { 'content-type': 'text/event-stream' } });
before(async () => {
    globalThis.fetch = (url, opts = {}) => {
        const u = new URL(String(url));
        if (u.hostname === '127.0.0.1') return realFetch(url, opts);
        if (u.pathname === '/tweak') { sent = JSON.parse(opts.body); return Promise.resolve(sse(worker)); }
        return Promise.resolve(new Response('{}', { status: 200 }));
    };
    const app = express(); app.set('trust proxy', true); app.use(express.json()); app.locals.proxyAdmin = { configured: false };
    app.use('/api/projects', projects);
    srv = await listen(app);
});
after(async () => { globalThis.fetch = realFetch; await srv.close(); });
const log = console.log, warn = console.warn, error = console.error;
beforeEach(() => { appEvents._resetForTests(); events = []; usage = []; sent = null; delete process.env.NOTHING_TO_CHANGE_ENABLED; delete process.env.ANSWERS_ENABLED; delete process.env.BUILD_NOTES_ENABLED; console.log = console.warn = console.error = () => {}; });
test.afterEach(() => { Object.assign(console, { log, warn, error }); });

let ip = 0;
const tweak = async (body = {}, user = owner) => {
    const res = await realFetch(`${srv.base}/api/projects/${PID}/tweak`, { method: 'POST', headers: { 'content-type': 'application/json', 'user-agent': 'Mozilla/5.0 t', authorization: `Bearer tok-${user}`, 'x-forwarded-for': `10.7.${(++ip >> 8) & 255}.${ip & 255}` }, body: JSON.stringify({ userId: user, tweakDescription: `add a reset button if there is none ${ip}`, ...body }) });
    return (await res.text()).split('\n').filter((l) => l.startsWith('data: ')).map((l) => JSON.parse(l.slice(6))).at(-1);
};
const as = async (user, fn) => { const was = owner; owner = user; try { return await fn(); } finally { owner = was; } };
const until = async (fn) => { for (let i = 0; i < 100 && !fn(); i++) await new Promise((r) => setTimeout(r, 20)); };
const names = () => events.map((e) => e.event).filter((e) => e.startsWith('tweak_') || e === 'answer_shown');
const NOTHING = { type: 'reply', reply: 'There is already a Reset button.', nothingChanged: true };

test('the builder is told it may say so; the switch turns that off', async () => {
    worker = { type: 'result', success: true, bundle: 'QUJD' };
    await tweak(); assert.equal(sent.nochange, true);
    process.env.NOTHING_TO_CHANGE_ENABLED = 'false';
    await tweak(); assert.equal('nochange' in sent, false);
});

test('a client that cannot show an answer gets the words as the message, and the change is given back', async () => {
    await as('old-client', async () => {
        worker = NOTHING;
        const last = await tweak({}, 'old-client');
        assert.deepEqual(last, { type: 'error', error: 'There is already a Reset button.', nothingChanged: true });
        await until(() => names().includes('tweak_unchanged'));
        assert.deepEqual(names(), ['tweak_started', 'tweak_submitted', 'tweak_unchanged']);
        assert.equal(usage.length, 0);
    });
});

test('a client that shows answers gets a reply, and the change is given back', async () => {
    process.env.ANSWERS_ENABLED = 'true';
    await as('new-client', async () => {
        worker = NOTHING;
        const last = await tweak({ capabilities: ['answer'] }, 'new-client');
        assert.equal(last.type, 'reply'); assert.equal(last.reply, 'There is already a Reset button.'); assert.equal(last.nothingChanged, true);
        assert.equal(usage.length, 0);
    });
});

test('after twenty in a day it counts like any change, and is still not an error for the person', async () => {
    process.env.ANSWERS_ENABLED = 'true';
    await as('many', async () => {
        worker = NOTHING;
        for (let i = 0; i < 20; i++) await tweak({ capabilities: ['answer'] }, 'many');
        assert.equal(usage.length, 0);
        const last = await tweak({ capabilities: ['answer'] }, 'many');
        assert.equal(last.type, 'reply'); assert.equal(usage.length, 1);
    });
});

test('files sent back as they were: delivered as before, given back, and counted apart', async () => {
    await as('same-files', async () => {
        worker = { type: 'result', success: true, unchanged: true, bundle: 'QUJD' };
        const last = await tweak({}, 'same-files');
        assert.equal(last.type, 'result'); assert.equal(usage.length, 0);
        await until(() => names().includes('tweak_unchanged'));
        assert.deepEqual(names().filter((n) => n !== 'tweak_timing'), ['tweak_started', 'tweak_submitted', 'tweak_unchanged']);
    });
});

test('a real change is counted and a real failure is still an error that stays counted', async () => {
    await as('real', async () => {
        worker = { type: 'result', success: true, bundle: 'QUJD' };
        assert.equal((await tweak({}, 'real')).type, 'result'); assert.equal(usage.length, 1);
        worker = { type: 'error', error: 'Could not apply the change. Please try again.' };
        const failed = await tweak({}, 'real');
        assert.deepEqual(failed, { type: 'error', error: 'Could not apply the change. Please try again.' });
        assert.equal(usage.length, 2);
    });
});

test('words from a builder that was not asked for them are not passed on', async () => {
    process.env.NOTHING_TO_CHANGE_ENABLED = 'false';
    await as('off', async () => {
        worker = NOTHING;
        const last = await tweak({}, 'off');
        assert.equal(last?.nothingChanged, undefined); assert.notEqual(last?.error, NOTHING.reply);
    });
});
