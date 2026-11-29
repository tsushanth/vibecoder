import '../helpers/env.mjs';
import test, { before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import { listen } from '../helpers/http.mjs';
import { stubSupabase, eqOf } from '../helpers/supabaseStub.mjs';
const { supabase } = await import('../../config/database.js');

const PID = '01234567-89ab-4def-8123-456789abcdef';
let projectReads = 0;
stubSupabase(supabase, (q) => {
    if (q.table === 'users') return { data: { email: 'o@example.com' }, error: null };
    if (q.table === 'projects') {
        projectReads += 1;
        if (q.single && eqOf(q, 'id') === PID) return { data: { id: PID, creator_id: 'owner-1', github_repo: 'app-x', preview_url: null, published_url: null }, error: null };
        return { data: null, error: { code: 'PGRST116' } };
    }
    return { data: [], error: null };
});
supabase.auth.getUser = async (t) => (String(t).startsWith('tok-') ? { data: { user: { id: String(t).slice(4), created_at: '2020-01-01T00:00:00.000Z' } }, error: null } : { data: { user: null }, error: { status: 401, message: 'bad' } });
const { default: router } = await import('../../routes/projects.routes.js');
const { isCommitSha } = await import('../../lib/commitId.js');

const realFetch = globalThis.fetch; let srv, workerCalls;
before(async () => {
    globalThis.fetch = (url, o = {}) => {
        const u = new URL(String(url));
        if (u.hostname === '127.0.0.1') return realFetch(url, o);
        workerCalls.push({ path: u.pathname, body: o.body });
        if (u.pathname === '/revert') return Promise.resolve(new Response(JSON.stringify({ bundle: 'QUJD', bundleSize: 3 }), { status: 200, headers: { 'content-type': 'application/json' } }));
        return Promise.resolve(new Response('{}', { status: 500 }));
    };
    const app = express(); app.set('trust proxy', true); app.use(express.json()); app.locals.proxyAdmin = { configured: false }; app.use('/api/projects', router);
    srv = await listen(app);
});
after(async () => { globalThis.fetch = realFetch; await srv.close(); });
beforeEach(() => { workerCalls = []; projectReads = 0; });

let n = 0;
const revert = async (sha) => {
    const o = console.log, e = console.error; console.log = console.error = () => {};
    try { return await realFetch(`${srv.base}/api/projects/${PID}/revert/${sha}`, { method: 'POST', headers: { 'content-type': 'application/json', authorization: 'Bearer tok-owner-1', 'x-forwarded-for': `10.9.${Math.floor(++n / 250)}.${n % 250}` }, body: JSON.stringify({ userId: 'owner-1' }) }); }
    finally { console.log = o; console.error = e; }
};

test('isCommitSha accepts 7 to 40 hex characters only', () => {
    for (const ok of ['abc1234', 'ABCDEF1', 'a'.repeat(40), '0123456789abcdef0123456789abcdef01234567']) assert.equal(isCommitSha(ok), true, ok);
    for (const bad of ['', 'abc123', 'a'.repeat(41), 'abc1234;ls', 'abc1234 ', ' abc1234', 'abc1234\n', 'abc123é', 'abc123１', '-abc1234', 'abc--123', null, undefined, 1234567, ['abc1234']]) assert.equal(isCommitSha(bad), false, String(bad));
});

test('revert rejects invalid ids with 400 before the project is read or the worker is called', async () => {
    const bad = ['abc123', 'a'.repeat(41), 'abc1234;ls', 'abc1234%3Bls', 'abc1234%24(id)', 'abc1234%60id%60', 'abc1234%0Als', 'abc1234%0D%0Als', '--upload-pack', '-abc1234', 'abc%201234', 'abc1234%20', 'abc%C3%A9123', '%EF%BC%91%EF%BC%91%EF%BC%91%EF%BC%91%EF%BC%91%EF%BC%91%EF%BC%91', 'HEAD', 'main', 'abc12.4'];
    for (const sha of bad) {
        const r = await revert(sha); await r.text();
        assert.equal(r.status, 400, sha);
    }
    assert.equal(workerCalls.length, 0); assert.equal(projectReads, 0);
});

test('revert with a valid id still reaches the worker', async () => {
    for (const sha of ['abc1234', 'ABCDEF1234', 'a'.repeat(40)]) {
        const r = await revert(sha); await r.text();
        assert.equal(r.status, 200, sha);
    }
    const sent = workerCalls.filter((c) => c.path === '/revert').map((c) => JSON.parse(c.body).commitSha);
    assert.deepEqual(sent, ['abc1234', 'ABCDEF1234', 'a'.repeat(40)]);
});
