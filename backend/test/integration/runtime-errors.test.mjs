import '../helpers/env.mjs';
process.env.APP_EVENTS_TEST = '1';
import test, { before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import { listen } from '../helpers/http.mjs';
import { stubSupabase } from '../helpers/supabaseStub.mjs';
const { supabase } = await import('../../config/database.js');

// "Fix this": a change that also carries what the app threw in the preview.
const PID = '01234567-89ab-cdef-0123-456789abcdef';
let events = [];
stubSupabase(supabase, (q) => {
    if (q.table === 'app_events') { if (q.op === 'insert') events.push(q.payload); return { data: null, error: null }; }
    if (q.table === 'users') return { data: { email: 'owner@example.com' }, error: null };
    if (q.table === 'subscription_usage' && q.op === 'insert') return { data: { id: 'u' }, error: null };
    if (q.table === 'projects' && q.single) return { data: { id: PID, title: 'T', creator_id: 'owner', bundle: 'QUJD', github_repo: 'app-1', preview_url: null, published_url: null }, error: null };
    return q.single ? { data: null, error: { code: 'PGRST116' } } : { data: [], error: null, count: 0 };
});
supabase.auth.getUser = async (t) => (String(t).startsWith('tok-') ? { data: { user: { id: String(t).slice(4) } }, error: null } : { data: { user: null }, error: { message: 'bad token' } });
const { default: projects } = await import('../../routes/projects.routes.js');
const { createEventsRouter } = await import('../../routes/events.routes.js');
const { appEvents } = await import('../../lib/appEventsInstance.js');

const realFetch = globalThis.fetch; let srv; let sent = []; let history = []; let signedIn = 'owner';
const sse = (e) => new Response(`data: ${JSON.stringify(e)}\n\n`, { status: 200, headers: { 'content-type': 'text/event-stream' } });
before(async () => {
    globalThis.fetch = (url, opts = {}) => {
        const u = new URL(String(url));
        if (u.hostname === '127.0.0.1') return realFetch(url, opts);
        if (u.pathname === '/tweak') { sent.push(JSON.parse(opts.body)); return Promise.resolve(sse({ type: 'result', success: true, bundle: 'Qg==', commitSha: 'abc1234' })); }
        if (u.pathname.startsWith('/versions/')) return Promise.resolve(new Response(JSON.stringify({ versions: history }), { status: 200 }));
        return Promise.resolve(new Response('{}', { status: 200 }));
    };
    const app = express(); app.set('trust proxy', true); app.use(express.json()); app.locals.proxyAdmin = { configured: false };
    app.use('/api/projects', projects); app.use('/api/events', createEventsRouter({ verifyUser: async () => signedIn }));
    srv = await listen(app);
});
after(async () => { globalThis.fetch = realFetch; await srv.close(); });
const log = console.log, warn = console.warn, error = console.error;
beforeEach(() => { appEvents._resetForTests(); events = []; sent = []; signedIn = 'owner'; console.log = console.warn = console.error = () => {}; });
test.afterEach(() => { Object.assign(console, { log, warn, error }); });

let ip = 0;
const call = (method, path, body) => realFetch(`${srv.base}${path}`, { method, headers: { 'content-type': 'application/json', 'user-agent': 'Mozilla/5.0 t', authorization: 'Bearer tok-owner', 'x-forwarded-for': `10.9.0.${++ip}` }, body: body && JSON.stringify(body) });
const tweak = async (extra) => (await call('POST', `/api/projects/${PID}/tweak`, { userId: 'owner', tweakDescription: 'Fix this error from the preview: x is null', ...extra })).text();
const until = async (fn) => { for (let i = 0; i < 100 && !fn(); i++) await new Promise((r) => setTimeout(r, 20)); };
const named = (name) => events.filter((e) => e.event === name);

test('without errors the builder gets exactly the words, as before', async () => {
    await tweak({});
    assert.equal(sent[0].tweakDescription, 'Fix this error from the preview: x is null');
    assert.deepEqual(Object.keys(sent[0]).sort(), ['nochange', 'projectId', 'repoName', 'stream', 'tweakDescription']);
    await until(() => named('tweak_ready').length);
    assert.equal(named('tweak_submitted')[0].props.via, 'typed');
    assert.equal('via' in named('tweak_ready')[0].props, false);
});

test('with errors the builder gets them after the words, and the events say it was a fix without any text', async () => {
    await tweak({ runtimeErrors: [{ message: 'Uncaught TypeError: zanzibar is null', after: 'Save' }] });
    assert.ok(sent[0].tweakDescription.startsWith('Fix this error from the preview: x is null\n\n[Errors from the preview]\n'));
    assert.match(sent[0].tweakDescription, /- Uncaught TypeError: zanzibar is null \(after pressing "Save"\)$/);
    await until(() => named('tweak_ready').length);
    assert.equal(named('tweak_submitted')[0].props.via, 'fix_error');
    assert.equal(named('tweak_ready')[0].props.via, 'fix_error');
    assert.equal(JSON.stringify(events).includes('zanzibar'), false);
});

test('errors that are not a list are ignored', async () => {
    await tweak({ runtimeErrors: 'DROP TABLE' });
    assert.equal(sent[0].tweakDescription, 'Fix this error from the preview: x is null');
});

test('the version list shows the words without the error block', async () => {
    history = [{ sha: 'a', message: 'Tweak: Fix this error from the preview: x is null\n\n[Errors from the preview]\nThe running app rep' }, { sha: 'b', message: 'Initial app creation' }];
    const body = await (await call('GET', `/api/projects/${PID}/versions`)).json();
    assert.deepEqual(body.versions.map((v) => v.message), ['Tweak: Fix this error from the preview: x is null', 'Initial app creation']);
});

test('being shown an error is counted for a signed-in person only, with no text', async () => {
    const ok = await call('POST', '/api/events/preview-error', { message: 'zanzibar' });
    assert.equal(ok.status, 200);
    await until(() => named('preview_error_shown').length);
    assert.deepEqual(named('preview_error_shown')[0].props, { internal: false, source: 'web' }); // internal: growth context (lib/growth.js)
    assert.equal(JSON.stringify(events).includes('zanzibar'), false);
    signedIn = null;
    assert.equal((await call('POST', '/api/events/preview-error', {})).status, 401);
});
