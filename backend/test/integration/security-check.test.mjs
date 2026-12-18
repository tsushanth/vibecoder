import '../helpers/env.mjs';
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import { listen } from '../helpers/http.mjs';
import { makeBuilder, eqOf } from '../helpers/supabaseStub.mjs';
const { writeZip } = await import('../../lib/zipKit.js');
const { createSecurityCheckRouter, createBuildLimitsRouter } = await import('../../routes/securityCheck.routes.js');

const PID = '11111111-2222-3333-4444-555555555555';
const GATED = 'aaaaaaaa-2222-3333-4444-555555555555';
const NOFILES = 'bbbbbbbb-2222-3333-4444-555555555555';
const BROKEN = 'cccccccc-2222-3333-4444-555555555555';
const zip = (files) => writeZip(Object.entries(files).map(([path, data]) => ({ path, data: Buffer.from(data) }))).toString('base64');
const SHOP = `<h1>Shop</h1><section id="manager"><h2>Shop manager</h2><h3>Edit products</h3><h3>Orders</h3><ul id="orderList"></ul></section>`;
const bundles = {
    [PID]: { bundle: zip({ 'index.html': SHOP, 'app.js': `vibe.db.list('orders')` }) },
    [GATED]: { bundle: zip({ 'index.html': SHOP, 'app.js': `if (await vibe.auth.isMaker()) show(); vibe.db.list('orders')` }) },
    [NOFILES]: { error: 404, code: 'no_files' },
    [BROKEN]: { bundle: 'bm90IGEgemlw' },
};
const projects = Object.fromEntries(Object.keys(bundles).map((id) => [id, { id, creator_id: 'owner-1', github_repo: `repo-${id}`, updated_at: '2026-12-16T10:00:00Z' }]));
let lookups = 0;
const supabase = { from: (table) => makeBuilder(table, (q) => { lookups++; const row = table === 'projects' ? projects[eqOf(q, 'id')] : null; return row ? { data: row, error: null } : { data: null, error: { code: 'PGRST116' } }; }) };
const tokens = { 'tok-owner': 'owner-1', 'tok-other': 'other-2' };
const verifyUser = async (req) => tokens[(req.headers.authorization || '').replace('Bearer ', '')] || null;
const loaded = [];
const loadBundle = async (p) => { loaded.push(p.id); return bundles[p.id]; };
let counts = { 'owner-1': 1 }; let free = true;
const countToday = async (uid, action) => { assert.equal(action, 'generation'); return counts[uid] === undefined ? 0 : counts[uid]; };
let srv;
before(async () => {
    const app = express();
    app.use('/api/projects/:id/security-check', createSecurityCheckRouter({ supabase, verifyUser, loadBundle, log: () => {}, maxPerMinute: 1000 }));
    app.use('/api/me/build-limits', createBuildLimitsRouter({ verifyUser, countToday, allFree: () => free, config: () => ({ dailyGenerations: 30, tweaksPerProject: 50 }), now: () => new Date('2026-12-16T15:30:00Z'), maxPerMinute: 1000 }));
    srv = await listen(app);
});
after(() => srv.close());
const get = (path, token = 'tok-owner') => fetch(`${srv.base}${path}`, { headers: token ? { authorization: `Bearer ${token}` } : {} });

test('security-check: 401 without a valid token, before any lookup', async () => {
    lookups = 0;
    assert.equal((await get(`/api/projects/${PID}/security-check`, null)).status, 401);
    assert.equal((await get(`/api/projects/${PID}/security-check`, 'tok-bogus')).status, 401);
    assert.equal(lookups, 0);
});

test('security-check: 404 for unknown and malformed ids, 403 for someone else\'s project (bundle never read)', async () => {
    loaded.length = 0;
    assert.equal((await get('/api/projects/99999999-2222-3333-4444-555555555555/security-check')).status, 404);
    assert.equal((await get('/api/projects/bad_id!/security-check')).status, 404);
    const r = await get(`/api/projects/${PID}/security-check`, 'tok-other');
    assert.equal(r.status, 403); assert.deepEqual(await r.json(), { error: 'forbidden' });
    assert.deepEqual(loaded, []);
});

test('security-check: the open shop manager is public_admin; gated with isMaker it is clean', async () => {
    const r = await get(`/api/projects/${PID}/security-check`);
    assert.equal(r.status, 200); assert.equal(r.headers.get('cache-control'), 'no-store');
    assert.deepEqual(await r.json(), { findings: [{ kind: 'public_admin', file: 'index.html' }], checked: true });
    const g = await get(`/api/projects/${GATED}/security-check`);
    assert.deepEqual(await g.json(), { findings: [], checked: true });
});

test('security-check: 503 check_unavailable when there are no files or the bundle is unreadable', async () => {
    for (const id of [NOFILES, BROKEN]) {
        const r = await get(`/api/projects/${id}/security-check`);
        assert.equal(r.status, 503); assert.deepEqual(await r.json(), { error: 'check_unavailable' });
    }
});

test('build-limits: 401 without a token', async () => {
    assert.equal((await get('/api/me/build-limits', null)).status, 401);
});

test('build-limits: used, limit, left and the next UTC midnight, from the same count the limit refuses on', async () => {
    free = true; counts = { 'owner-1': 1 };
    const r = await get('/api/me/build-limits');
    assert.equal(r.status, 200);
    assert.deepEqual(await r.json(), { builds: { used: 1, limit: 30, left: 29, resetsAt: '2026-12-17T00:00:00Z' }, changesPerProject: 50, allFree: true });
    counts = { 'owner-1': 33 };
    assert.deepEqual((await (await get('/api/me/build-limits')).json()).builds, { used: 33, limit: 30, left: 0, resetsAt: '2026-12-17T00:00:00Z' });
    assert.equal((await (await get('/api/me/build-limits', 'tok-other')).json()).builds.used, 0);
});

test('build-limits: a failed count is 503 (clients hide the line); all-free off has no daily cap', async () => {
    counts = { 'owner-1': null };
    const r = await get('/api/me/build-limits');
    assert.equal(r.status, 503); assert.deepEqual(await r.json(), { error: 'limits_unavailable' });
    counts = { 'owner-1': 4 }; free = false;
    assert.deepEqual(await (await get('/api/me/build-limits')).json(), { builds: { used: 4, limit: null, left: null, resetsAt: '2026-12-17T00:00:00Z' }, changesPerProject: null, allFree: false });
    free = true;
});
