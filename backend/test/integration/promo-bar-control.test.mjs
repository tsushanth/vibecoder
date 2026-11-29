import '../helpers/env.mjs';
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import { listen } from '../helpers/http.mjs';
import { stubSupabase, eqOf } from '../helpers/supabaseStub.mjs';
const { supabase } = await import('../../config/database.js');

// The creator's "hide the Built with VibeBuild bar" setting: off by default (switch unset), stored per project on the deployment row.
const ACCOUNTS = { owner: 'owner@example.com', other: 'other@example.com', 'device-1': null };
const ACTIVE = { id: 'd1', subdomain: 'my-app', status: 'active', deployed_at: '2026-11-01T00:00:00Z', ads_enabled: false, hide_promo_bar: false };
let rows = [{ ...ACTIVE }]; let projectCreator = 'owner'; let columnMissing = false;
const writes = []; const selects = [];
const colsOf = (q) => String(q.filters.find((f) => f[0] === 'select')?.[1] ?? '');
stubSupabase(supabase, (q) => {
    if (q.op !== 'select') writes.push({ table: q.table, op: q.op, payload: q.payload, project: eqOf(q, 'project_id'), id: eqOf(q, 'id') });
    if (q.table === 'users' && q.op === 'select') { const id = eqOf(q, 'user_id'); return { data: id in ACCOUNTS ? { email: ACCOUNTS[id] } : null, error: null }; }
    if (q.table === 'projects' && q.op === 'select' && q.single) return { data: { creator_id: projectCreator }, error: null };
    if (q.table === 'deployments' && q.op === 'select') {
        selects.push({ cols: colsOf(q), single: q.single });
        if (columnMissing && colsOf(q).includes('hide_promo_bar')) return { data: null, error: { code: '42703', message: 'column does not exist' } };
        if (q.single) return rows.length === 1 ? { data: rows[0], error: null } : { data: null, error: { code: 'PGRST116' } }; // .single() fails on 0 or 2+ rows
        return { data: [...rows].sort((a, b) => String(b.deployed_at).localeCompare(String(a.deployed_at))), error: null };
    }
    if (q.table === 'deployments' && q.op === 'update' && columnMissing && 'hide_promo_bar' in (q.payload || {})) return { data: null, error: { code: '42703', message: 'column "hide_promo_bar" of relation "deployments" does not exist' } };
    return { data: null, error: null };
});
supabase.auth.getUser = async (t) => (String(t).startsWith('tok-') ? { data: { user: { id: String(t).slice(4) } }, error: null } : { data: { user: null }, error: { message: 'bad token' } });
const { default: deployRouter } = await import('../../routes/deploy.routes.js');

const realFetch = globalThis.fetch; let srv;
before(async () => {
    const app = express(); app.use(express.json()); app.locals.proxyAdmin = { configured: false };
    app.use('/api/deploy', deployRouter);
    srv = await listen(app);
});
after(async () => { await srv.close(); });
const reset = () => { writes.length = 0; selects.length = 0; rows = [{ ...ACTIVE }]; projectCreator = 'owner'; columnMissing = false; };
const quiet = async (fn) => { const o = { l: console.log, e: console.error, w: console.warn }; console.log = console.error = console.warn = () => {}; try { return await fn(); } finally { console.log = o.l; console.error = o.e; console.warn = o.w; } };
const post = (body, token) => quiet(() => realFetch(`${srv.base}/api/deploy/p1/promo-bar`, { method: 'POST', headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) }, body: JSON.stringify(body) }));
const get = () => quiet(() => realFetch(`${srv.base}/api/deploy/p1/deploy`));
const withSwitch = async (v, fn) => { const old = process.env.VIBEBUILD_PROMO_BAR_CONTROL; if (v === undefined) delete process.env.VIBEBUILD_PROMO_BAR_CONTROL; else process.env.VIBEBUILD_PROMO_BAR_CONTROL = v; try { return await fn(); } finally { if (old === undefined) delete process.env.VIBEBUILD_PROMO_BAR_CONTROL; else process.env.VIBEBUILD_PROMO_BAR_CONTROL = old; } };

test('switch off: the setting route does not exist and nothing is written', async () => {
    await withSwitch(undefined, async () => {
        reset(); const r = await post({ userId: 'owner', hidden: true }, 'tok-owner'); await r.text();
        assert.equal(r.status, 404); assert.deepEqual(writes, []);
    });
});

test('switch off: the deploy status answer is byte-identical to before (no new fields, same column list, same single-row query)', async () => {
    await withSwitch(undefined, async () => {
        reset(); const r = await get();
        assert.equal(await r.text(), JSON.stringify({ success: true, deployed: true, deploymentId: 'd1', subdomain: 'my-app', url: 'https://my-app.vibebuild.cc', deployedAt: '2026-11-01T00:00:00Z', adsEnabled: false }));
        assert.deepEqual(selects, [{ cols: 'id, subdomain, status, deployed_at, ads_enabled', single: true }]);
    });
});

test('switch on: the owner hides the bar, stored on the current deployment row of the project', async () => {
    await withSwitch('1', async () => {
        reset(); const r = await post({ userId: 'owner', hidden: true }, 'tok-owner');
        assert.equal(r.status, 200); assert.deepEqual(await r.json(), { success: true, promoBarHidden: true });
        assert.deepEqual(writes, [{ table: 'deployments', op: 'update', payload: { hide_promo_bar: true }, project: undefined, id: 'd1' }]);
    });
});

test('switch on: showing it again is the same call with false', async () => {
    await withSwitch('1', async () => {
        reset(); const r = await post({ userId: 'owner', hidden: false }, 'tok-owner');
        assert.equal(r.status, 200); assert.deepEqual(writes.map((w) => w.payload), [{ hide_promo_bar: false }]);
    });
});

test('switch on: someone else, a missing token or a bad body changes nothing', async () => {
    await withSwitch('1', async () => {
        reset(); let r = await post({ userId: 'owner', hidden: true }); await r.text(); assert.equal(r.status, 401);
        r = await post({ userId: 'owner', hidden: true }, 'tok-other'); await r.text(); assert.equal(r.status, 403);
        r = await post({ userId: 'other', hidden: true }, 'tok-other'); await r.text(); assert.equal(r.status, 403); // signed in, but not the project's creator
        r = await post({ userId: 'owner', hidden: 'yes' }, 'tok-owner'); await r.text(); assert.equal(r.status, 400);
        r = await post({ hidden: true }, 'tok-owner'); await r.text(); assert.equal(r.status, 400);
        assert.deepEqual(writes, []);
    });
});

test('switch on: an anonymous creator id needs a verified token too (this setting is not open to anyone who knows the id)', async () => {
    await withSwitch('1', async () => {
        reset(); projectCreator = 'device-1';
        let r = await post({ userId: 'device-1', hidden: true }); await r.text(); assert.equal(r.status, 401);
        assert.deepEqual(writes, []);
        r = await post({ userId: 'device-1', hidden: true }, 'tok-device-1'); await r.text(); assert.equal(r.status, 200); // a verified token for that same id still works
    });
});

test('switch on: an app that is not published (no row, or only an unpublished one) has nothing to change', async () => {
    await withSwitch('1', async () => {
        reset(); rows = []; let r = await post({ userId: 'owner', hidden: true }, 'tok-owner'); await r.text();
        assert.equal(r.status, 409);
        rows = [{ ...ACTIVE, status: 'deleted' }]; r = await post({ userId: 'owner', hidden: true }, 'tok-owner'); await r.text();
        assert.equal(r.status, 409); assert.deepEqual(writes, []);
    });
});

test('switch on: unpublish then republish under a new name leaves two rows; the active one is used, not a 409', async () => {
    await withSwitch('1', async () => {
        reset();
        rows = [{ ...ACTIVE, id: 'old', subdomain: 'old-name', status: 'deleted', deployed_at: '2026-10-01T00:00:00Z' }, { ...ACTIVE, id: 'new', subdomain: 'new-name', status: 'active', deployed_at: '2026-11-20T00:00:00Z', hide_promo_bar: true }];
        const r = await post({ userId: 'owner', hidden: false }, 'tok-owner');
        assert.equal(r.status, 200);
        assert.deepEqual(writes, [{ table: 'deployments', op: 'update', payload: { hide_promo_bar: false }, project: undefined, id: 'new' }]);
        const body = await (await get()).json();
        assert.equal(body.deployed, true); assert.equal(body.subdomain, 'new-name'); assert.equal(body.promoBarHidden, true);
    });
});

test('switch on: the deploy status answer reports the control and the current value', async () => {
    await withSwitch('1', async () => {
        reset(); let body = await (await get()).json();
        assert.equal(body.promoBarControl, true); assert.equal(body.promoBarHidden, false);
        assert.ok(selects.some((s) => s.cols.includes('hide_promo_bar')));
        rows[0].hide_promo_bar = true; body = await (await get()).json();
        assert.equal(body.promoBarHidden, true);
    });
});

test('switch on but the migration is missing: published apps still show as published, the control is just not offered', async () => {
    await withSwitch('1', async () => {
        reset(); columnMissing = true;
        const r = await get(); const body = await r.json();
        assert.equal(r.status, 200);
        assert.equal(body.deployed, true); assert.equal(body.subdomain, 'my-app');
        assert.equal(body.promoBarControl, false); assert.ok(!('promoBarHidden' in body));
        const w = await post({ userId: 'owner', hidden: true }, 'tok-owner'); await w.text();
        assert.equal(w.status, 503); // a clear refusal (the update failed on the missing column), not "publish first"
    });
});
