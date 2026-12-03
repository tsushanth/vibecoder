// The GitHub export route trusted a userId in the body, and creator ids are public. With GITHUB_EXPORT_UI_ENABLED the caller must
// prove the id with their own token; with it off the route is exactly as before.
import '../helpers/env.mjs';
import test, { before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import { listen } from '../helpers/http.mjs';
import { stubSupabase, eqOf } from '../helpers/supabaseStub.mjs';
const { supabase } = await import('../../config/database.js');

const PID = '44444444-4444-4444-8444-444444444444';
let projectReads = 0;
stubSupabase(supabase, (q) => {
    if (q.table === 'users') return { data: { email: `${eqOf(q, 'user_id')}@example.com` }, error: null };
    if (q.table === 'projects' && q.single) { projectReads += 1; return { data: { id: PID, creator_id: 'owner-1', github_repo: null, bundle: null }, error: null }; }
    return { data: [], error: null };
});
supabase.auth.getUser = async (t) => (String(t).startsWith('tok-') ? { data: { user: { id: String(t).slice(4) } }, error: null } : { data: { user: null }, error: { status: 401, message: 'bad' } });
const gh = await import('../../routes/github.routes.js');

const realFetch = globalThis.fetch; let srv, ipN = 0, outbound;
const TOKEN = 'github_pat_' + 'X'.repeat(30);
before(async () => {
    globalThis.fetch = (url, o = {}) => { const u = new URL(String(url)); if (u.hostname === '127.0.0.1') return realFetch(url, o); outbound.push(String(url)); return Promise.reject(new Error('no network in tests')); };
    const app = express(); app.set('trust proxy', true); app.use(express.json()); app.use('/api/github', gh.default);
    srv = await listen(app);
});
after(async () => { globalThis.fetch = realFetch; await srv.close(); });
beforeEach(() => { projectReads = 0; outbound = []; delete process.env.GITHUB_EXPORT_UI_ENABLED; });
const call = (method, path, body, token) => realFetch(`${srv.base}/api/github${path}`, { method, headers: { 'content-type': 'application/json', 'X-Forwarded-For': `10.5.0.${++ipN % 250}`, ...(token ? { authorization: `Bearer ${token}` } : {}) }, body: body ? JSON.stringify(body) : undefined });
const exp = (userId, token) => call('POST', '/export', { projectId: PID, userId, token: TOKEN, owner: 'octocat', repo: 'hello' }, token);
const quiet = async (fn) => { const e = console.error, l = console.log; console.error = console.log = () => {}; try { return await fn(); } finally { console.error = e; console.log = l; } };

test('flag off: unchanged behaviour (a body userId alone reaches the project lookup)', async () => {
    const r = await quiet(() => exp('owner-1')); await r.text();
    assert.equal(projectReads, 1); assert.notEqual(r.status, 401);
});

test('flag on: no token -> 401, someone else\'s token -> 403, both before the project is read or GitHub is contacted', async () => {
    process.env.GITHUB_EXPORT_UI_ENABLED = '1';
    const a = await quiet(() => exp('owner-1')); assert.equal(a.status, 401); await a.text();
    const b = await quiet(() => exp('owner-1', 'tok-stranger')); assert.equal(b.status, 403); await b.text();
    const c = await quiet(() => exp('owner-1', 'garbage')); assert.equal(c.status, 401); await c.text();
    assert.equal(projectReads, 0); assert.equal(outbound.length, 0);
});

test('flag on: an anonymous (email-less) account cannot export by id alone either', async () => {
    process.env.GITHUB_EXPORT_UI_ENABLED = '1';
    const r = await quiet(() => exp('device-1')); assert.equal(r.status, 401); await r.text();
});

test('flag on: the creator\'s own token gets through to the project check', async () => {
    process.env.GITHUB_EXPORT_UI_ENABLED = '1';
    const r = await quiet(() => exp('owner-1', 'tok-owner-1')); await r.text();
    assert.equal(projectReads, 1); assert.notEqual(r.status, 401); assert.notEqual(r.status, 403);
});

test('status: 404 with the flag off; with it on, token export is available and GitHub sign-in is reported as not configured', async () => {
    assert.equal((await call('GET', '/status')).status, 404);
    process.env.GITHUB_EXPORT_UI_ENABLED = '1';
    const r = await call('GET', '/status');
    assert.deepEqual(await r.json(), { success: true, tokenExport: true, oauth: { configured: false } });
    assert.equal(r.headers.get('cache-control'), 'no-store');
});
