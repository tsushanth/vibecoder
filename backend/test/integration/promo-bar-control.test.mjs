import '../helpers/env.mjs';
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import { listen } from '../helpers/http.mjs';
import { stubSupabase, eqOf } from '../helpers/supabaseStub.mjs';
const { supabase } = await import('../../config/database.js');

// The creator's "hide the Built with VibeBuild bar" setting: off by default (switch unset), stored per project on the deployment row.
const ACCOUNTS = { owner: 'owner@example.com', other: 'other@example.com' };
let deployment = { id: 'd1', subdomain: 'my-app', status: 'active', deployed_at: '2026-11-01T00:00:00Z', ads_enabled: false, hide_promo_bar: false };
let hasDeployment = true; const writes = []; const selects = [];
stubSupabase(supabase, (q) => {
    if (q.op !== 'select') writes.push({ table: q.table, op: q.op, payload: q.payload, project: eqOf(q, 'project_id') });
    if (q.table === 'users' && q.op === 'select') { const id = eqOf(q, 'user_id'); return { data: id in ACCOUNTS ? { email: ACCOUNTS[id] } : null, error: null }; }
    if (q.table === 'projects' && q.op === 'select' && q.single) return { data: { creator_id: 'owner' }, error: null };
    if (q.table === 'deployments' && q.op === 'select' && q.single) return hasDeployment ? { data: deployment, error: null } : { data: null, error: { code: 'PGRST116' } };
    return { data: null, error: null };
});
// Record the column list the GET asks for: with the switch off it must be exactly the old list.
const realFrom = supabase.from;
supabase.from = (t) => { const b = realFrom(t); return new Proxy(b, { get(target, p) { if (p === 'select') return (cols) => { selects.push({ table: t, cols }); return target.select(cols); }; return Reflect.get(target, p); } }); };
supabase.auth.getUser = async (t) => (String(t).startsWith('tok-') ? { data: { user: { id: String(t).slice(4) } }, error: null } : { data: { user: null }, error: { message: 'bad token' } });
const { default: deployRouter } = await import('../../routes/deploy.routes.js');

const realFetch = globalThis.fetch; let srv;
before(async () => {
    const app = express(); app.use(express.json()); app.locals.proxyAdmin = { configured: false };
    app.use('/api/deploy', deployRouter);
    srv = await listen(app);
});
after(async () => { await srv.close(); });
const reset = () => { writes.length = 0; selects.length = 0; hasDeployment = true; deployment = { ...deployment, hide_promo_bar: false }; };
const quiet = async (fn) => { const o = { l: console.log, e: console.error }; console.log = console.error = () => {}; try { return await fn(); } finally { console.log = o.l; console.error = o.e; } };
const post = (body, token) => quiet(() => realFetch(`${srv.base}/api/deploy/p1/promo-bar`, { method: 'POST', headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) }, body: JSON.stringify(body) }));
const get = () => quiet(() => realFetch(`${srv.base}/api/deploy/p1/deploy`));
const withSwitch = async (v, fn) => { const old = process.env.VIBEBUILD_PROMO_BAR_CONTROL; if (v === undefined) delete process.env.VIBEBUILD_PROMO_BAR_CONTROL; else process.env.VIBEBUILD_PROMO_BAR_CONTROL = v; try { return await fn(); } finally { if (old === undefined) delete process.env.VIBEBUILD_PROMO_BAR_CONTROL; else process.env.VIBEBUILD_PROMO_BAR_CONTROL = old; } };

test('switch off: the setting route does not exist and nothing is written', async () => {
    await withSwitch(undefined, async () => {
        reset(); const r = await post({ userId: 'owner', hidden: true }, 'tok-owner'); await r.text();
        assert.equal(r.status, 404); assert.deepEqual(writes, []);
    });
});

test('switch off: the deploy status answer is byte-identical to before (no new fields, same column list)', async () => {
    await withSwitch(undefined, async () => {
        reset(); const r = await get();
        assert.equal(await r.text(), JSON.stringify({ success: true, deployed: true, deploymentId: 'd1', subdomain: 'my-app', url: 'https://my-app.vibebuild.cc', deployedAt: '2026-11-01T00:00:00Z', adsEnabled: false }));
        assert.deepEqual(selects.filter((s) => s.table === 'deployments').map((s) => s.cols), ['id, subdomain, status, deployed_at, ads_enabled']);
    });
});

test('switch on: the owner hides the bar, stored on the project\'s deployment row', async () => {
    await withSwitch('1', async () => {
        reset(); const r = await post({ userId: 'owner', hidden: true }, 'tok-owner');
        assert.equal(r.status, 200); assert.deepEqual(await r.json(), { success: true, promoBarHidden: true });
        assert.deepEqual(writes, [{ table: 'deployments', op: 'update', payload: { hide_promo_bar: true }, project: 'p1' }]);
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

test('switch on: an app that is not published has nothing to change', async () => {
    await withSwitch('1', async () => {
        reset(); hasDeployment = false; const r = await post({ userId: 'owner', hidden: true }, 'tok-owner'); await r.text();
        assert.equal(r.status, 409); assert.deepEqual(writes, []);
    });
});

test('switch on: the deploy status answer reports the control and the current value', async () => {
    await withSwitch('1', async () => {
        reset(); let body = await (await get()).json();
        assert.equal(body.promoBarControl, true); assert.equal(body.promoBarHidden, false);
        assert.ok(selects.some((s) => s.table === 'deployments' && s.cols.includes('hide_promo_bar')));
        deployment.hide_promo_bar = true; body = await (await get()).json();
        assert.equal(body.promoBarHidden, true);
    });
});
