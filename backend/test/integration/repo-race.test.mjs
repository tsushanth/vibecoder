import '../helpers/env.mjs';
import test, { before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import { listen } from '../helpers/http.mjs';
import { stubSupabase } from '../helpers/supabaseStub.mjs';
const { supabase } = await import('../../config/database.js');

// A change sent in the seconds after "ready", while the build is still linking its repo (version history), used to make a second repo
// with the same name, fail, and answer 500 "Failed to initialize project repository" (seen live 29 Dec). Now it waits for that link.
const PID = '01234567-89ab-cdef-0123-456789abcdef';
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
let row; let inits = 0; let tweaks = [];
stubSupabase(supabase, (q) => {
    if (q.table === 'users') return { data: { email: 'owner@example.com' }, error: null };
    if (q.table === 'subscription_usage' && q.op === 'insert') return { data: { id: 'u' }, error: null };
    if (q.table === 'projects' && q.op === 'update') {
        const onlyIfNone = q.filters.some(([op, col]) => op === 'is' && col === 'github_repo');
        if ('github_repo' in q.payload && !(onlyIfNone && row.github_repo)) row.github_repo = q.payload.github_repo;
        return { data: [{ id: PID }], error: null };
    }
    if (q.table === 'projects' && q.single) return { data: { ...row }, error: null };
    return q.single ? { data: null, error: { code: 'PGRST116' } } : { data: [], error: null, count: 0 };
});
supabase.auth.getUser = async (t) => (String(t).startsWith('tok-') ? { data: { user: { id: String(t).slice(4) } }, error: null } : { data: { user: null }, error: { message: 'bad token' } });
const { default: router, linkProjectRepo, repoForChange } = await import('../../routes/projects.routes.js');

const realFetch = globalThis.fetch; let srv;
before(async () => {
    globalThis.fetch = async (url, opts = {}) => {
        const u = new URL(String(url));
        if (u.hostname === '127.0.0.1') return realFetch(url, opts);
        if (u.pathname === '/init-repo') {
            inits += 1;
            // the first init (the build's own link) succeeds after a moment; a second one for the same project fails, as git does
            if (inits === 1) { await wait(300); return new Response(JSON.stringify({ repoName: `app-${PID}` }), { status: 200 }); }
            return new Response(JSON.stringify({ error: 'Failed to initialize repo: Command failed: git push' }), { status: 500 });
        }
        if (u.pathname === '/tweak') {
            tweaks.push(JSON.parse(opts.body));
            return new Response(`data: ${JSON.stringify({ type: 'result', success: true, bundle: 'QkJC', commitSha: 'abc1234' })}\n\n`, { status: 200 });
        }
        return new Response('{}', { status: 200 });
    };
    const app = express(); app.set('trust proxy', true); app.use(express.json()); app.locals.proxyAdmin = { configured: false }; app.use('/api/projects', router);
    srv = await listen(app);
});
after(async () => { globalThis.fetch = realFetch; await srv.close(); });
const log = console.log, warn = console.warn, error = console.error;
beforeEach(() => { row = { id: PID, title: 'T', creator_id: 'owner', bundle: 'QUJD', github_repo: null, preview_url: null, published_url: null, status: 'ready' }; inits = 0; tweaks = []; console.log = console.warn = console.error = () => {}; });
test.afterEach(() => { Object.assign(console, { log, warn, error }); });

const tweak = async (words) => {
    const r = await realFetch(`${srv.base}/api/projects/${PID}/tweak`, { method: 'POST', headers: { 'content-type': 'application/json', authorization: 'Bearer tok-owner' }, body: JSON.stringify({ userId: 'owner', tweakDescription: words }) });
    return { status: r.status, text: await r.text() };
};

test('a change sent while the build links its repo waits for that link and uses it (no second repo, no 500)', async () => {
    const linking = linkProjectRepo(PID, 'QUJD', 'build-complete'); // the build just read as ready
    const r = await tweak('fix it');
    assert.equal(r.status, 200, r.text);
    assert.match(r.text, /"type":"result"/);
    assert.equal(inits, 1, 'only the build made the repo');
    assert.equal(tweaks[0].repoName, `app-${PID}`);
    assert.deepEqual(await linking, { repoName: `app-${PID}` });
});

test('when the change\'s own repo set-up fails because another call recorded the repo meanwhile, it uses that repo', async () => {
    const got = await repoForChange(PID, 'QUJD', { init: async () => ({ failed: true, status: 500 }), wait: async () => `app-${PID}` });
    assert.deepEqual(got, { repoName: `app-${PID}`, waited: true });
});

test('a real failure still fails as before', async () => {
    const got = await repoForChange(PID, 'QUJD', { init: async () => ({ failed: true, status: 500 }), wait: async () => null });
    assert.deepEqual(got, { failed: true, status: 500 });
    inits = 1; // the next /init-repo fails
    // the route reads the row again for up to ~15 s before giving up
    const r = await Promise.race([tweak('fix it'), wait(20000).then(() => ({ status: 'slow' }))]);
    assert.equal(r.status, 500);
    assert.match(r.text, /Failed to initialize project repository/);
});

test('linkProjectRepo: two calls for one project share one link', async () => {
    const [a, b] = await Promise.all([linkProjectRepo(PID, 'QUJD', 'generate'), linkProjectRepo(PID, 'QUJD', 'build-complete')]);
    assert.deepEqual(a, b); assert.equal(inits, 1);
});
