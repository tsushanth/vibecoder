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
const GUESTPRODUCTS = 'dddddddd-2222-3333-4444-555555555555';
const BADSCHEMA = 'eeeeeeee-2222-3333-4444-555555555555';
const PAYURL = 'ffffffff-2222-3333-4444-555555555555';
const BUILDING = '88888888-2222-3333-4444-555555555555';
const zip = (files) => writeZip(Object.entries(files).map(([path, data]) => ({ path, data: Buffer.from(data) }))).toString('base64');
const SHOP = `<h1>Shop</h1><section id="manager"><h2>Shop manager</h2><h3>Edit products</h3><h3>Orders</h3><ul id="orderList"></ul></section>`;
const bundles = {
    [PID]: { bundle: zip({ 'index.html': SHOP, 'app.js': `vibe.db.list('orders')` }) },
    [GATED]: { bundle: zip({ 'index.html': SHOP, 'app.js': `if (await vibe.auth.isMaker()) show(); vibe.db.list('orders')` }) },
    [NOFILES]: { error: 404, code: 'no_files' },
    [BROKEN]: { bundle: 'bm90IGEgemlw' },
    [GUESTPRODUCTS]: { bundle: zip({ 'index.html': '<h1>Shop</h1>', 'vibe.schema.json': JSON.stringify({ version: 1, tables: { products: { access: 'guest', columns: { name: { type: 'text' } } }, votes: { access: 'guest', columns: { choice: { type: 'text' } } } } }) }) },
    [BADSCHEMA]: { bundle: zip({ 'index.html': '<h1>x</h1>', 'vibe.schema.json': '{oops' }) },
    [PAYURL]: { bundle: zip({ 'index.html': '<h1>Recipes</h1>', 'app.js': `if (location.search.includes('vibe_pay=success')) unlockPremium();` }) },
    [BUILDING]: { error: 404, code: 'no_files' },
};
const projects = Object.fromEntries(Object.keys(bundles).map((id) => [id, { id, creator_id: 'owner-1', github_repo: `repo-${id}`, updated_at: '2026-12-16T10:00:00Z', status: id === BUILDING ? 'building' : 'ready' }]));
let lookups = 0;
const supabase = { from: (table) => makeBuilder(table, (q) => { lookups++; const row = table === 'projects' ? projects[eqOf(q, 'id')] : null; return row ? { data: row, error: null } : { data: null, error: { code: 'PGRST116' } }; }) };
const tokens = { 'tok-owner': 'owner-1', 'tok-other': 'other-2' };
const verifyUser = async (req) => tokens[(req.headers.authorization || '').replace('Bearer ', '')] || null;
const loaded = [];
const loadBundle = async (p) => { loaded.push(p.id); return bundles[p.id]; };
let counts = { 'owner-1': 1 }; let free = true;
const countToday = async (uid, action) => { assert.equal(action, 'generation'); return counts[uid] === undefined ? 0 : counts[uid]; };
let srv;
let scanOn = false; // SECURITY_SCAN_ENABLED, per test
before(async () => {
    const app = express();
    app.use('/api/projects/:id/security-check', createSecurityCheckRouter({ supabase, verifyUser, loadBundle, scanOn: () => scanOn, log: () => {}, maxPerMinute: 1000 }));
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

test('security-check: 503 check_unavailable when the bundle is unreadable; 404 no_files when there is no code; 409 not_ready while building', async () => {
    const r = await get(`/api/projects/${BROKEN}/security-check`);
    assert.equal(r.status, 503); assert.deepEqual(await r.json(), { error: 'check_unavailable' });
    const n = await get(`/api/projects/${NOFILES}/security-check`);
    assert.equal(n.status, 404); assert.deepEqual(await n.json(), { error: 'no_files' });
    const before = loaded.length;
    const b = await get(`/api/projects/${BUILDING}/security-check`);
    assert.equal(b.status, 409); assert.deepEqual(await b.json(), { error: 'not_ready' });
    assert.equal(loaded.length, before); // no bundle read for a build that has none yet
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

test('security-check v2 (switch on): severity, fix words, scanned counts; old kinds keep their names', async () => {
    scanOn = true;
    try {
        const r = await (await get(`/api/projects/${PID}/security-check`)).json();
        assert.equal(r.checked, true); assert.equal(r.version, 2); assert.deepEqual(r.scanned, { files: 2, tables: 0 });
        assert.equal(r.findings.length, 1);
        assert.equal(r.findings[0].kind, 'public_admin'); assert.equal(r.findings[0].severity, 'serious'); assert.equal(r.findings[0].file, 'index.html');
        assert.match(r.findings[0].fix.words, /^Security fix: .*vibe\.auth\.isMaker\(\)/);
        assert.deepEqual(await (await get(`/api/projects/${GATED}/security-check`)).json(), { findings: [], checked: true, version: 2, scanned: { files: 2, tables: 0 } });
        const g = await (await get(`/api/projects/${GUESTPRODUCTS}/security-check`)).json();
        assert.deepEqual(g.findings.map((f) => [f.kind, f.severity, f.tables]), [['anyone_can_write', 'serious', ['products']]]);
        const p = await (await get(`/api/projects/${PAYURL}/security-check`)).json();
        assert.deepEqual(p.findings.map((f) => [f.kind, f.file]), [['payment_from_url', 'app.js']]);
    } finally { scanOn = false; }
});

test('security-check v2: an unreadable bundle or schema is 503, never "no findings"', async () => {
    scanOn = true;
    try {
        for (const id of [BROKEN, BADSCHEMA]) {
            const r = await get(`/api/projects/${id}/security-check`);
            assert.equal(r.status, 503, id); assert.deepEqual(await r.json(), { error: 'check_unavailable' });
        }
        assert.equal((await get(`/api/projects/${NOFILES}/security-check`)).status, 404); // nothing to check is not "no findings" either
    } finally { scanOn = false; }
});

test('security-check with the switch off answers exactly as before (no severity, no version)', async () => {
    const r = await (await get(`/api/projects/${GUESTPRODUCTS}/security-check`)).json();
    assert.deepEqual(r, { findings: [], checked: true });
    assert.deepEqual(await (await get(`/api/projects/${BADSCHEMA}/security-check`)).json(), { findings: [], checked: true });
});
