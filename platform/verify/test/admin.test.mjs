import './no-network.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { createVerifyAdmin } from '../admin.js';
import { createVerifyService } from '../service.js';
import { createSpendGuard } from '../spend.js';
import { loadVerifyConfig } from '../config.js';
import { createAdmin } from '../../proxy-app/admin.js';
import { MK, memoryStore, fakeAppStore, fakeVerifyStore, fakeVerifier, fakeSearcher, fakeClock, publicResolve, fakeFetch } from './fakes.mjs';
import { createCrawler } from '../crawler.js';
import { hashAddress } from '../address.js';

function mk() {
    const clock = fakeClock(); const store = fakeVerifyStore({ unlocked: [] }); const limiterStore = memoryStore({ now: clock.now });
    const cfg = loadVerifyConfig({ VERIFY_ENABLED: 'true' }); const appStore = fakeAppStore();
    const svc = createVerifyService({ getConfig: () => cfg, verifier: fakeVerifier(), searcher: fakeSearcher(), crawler: createCrawler({ fetchImpl: fakeFetch(), resolve: publicResolve }), resolve: publicResolve, store, limiterStore, appStore, masterKey: MK, spend: createSpendGuard({ getConfig: () => cfg, limiterStore, now: clock.now }), now: clock.now });
    const admin = createVerifyAdmin({ svc, store, appStore, now: clock.now });
    const call = (appId, name, method, body, query) => admin({ appId, name, method, query: query ? new URLSearchParams(query) : undefined, readBody: async () => (body === 'TOOBIG' ? { error: 413 } : { value: body }) });
    return { call, store, svc, clock };
}

test('GET describes a locked project; POST unlocks it (what the backend does for a verified creator) and sets per-project overrides', async () => {
    const t = mk();
    let r = await t.call('app-a', undefined, 'GET'); assert.equal(r.status, 200); assert.equal(r.body.unlocked, false); assert.equal(r.body.quotas.freeFindsPerMonth, 10);
    r = await t.call('app-a', undefined, 'POST', { unlocked: true, declared: true }); assert.equal(r.status, 200); assert.equal(r.body.unlocked, true); assert.equal(r.body.declared, true);
    r = await t.call('app-a', undefined, 'POST', { overrides: { freeFindsPerMonth: 25, findsPerDay: 100 } }); assert.equal(r.body.quotas.freeFindsPerMonth, 25); assert.equal(r.body.unlocked, true, 'overrides alone leave the unlock as it was');
    r = await t.call('app-a', undefined, 'POST', { unlocked: false }); assert.equal(r.body.unlocked, false); assert.equal(r.body.quotas.freeFindsPerMonth, 25, 'unlock alone leaves the overrides');
    r = await t.call('app-a', undefined, 'POST', { overrides: {} }); assert.equal(r.body.quotas.freeFindsPerMonth, 10, '{} clears the overrides');
});

test('validation: types, unknown quotas, out-of-range numbers, empty body, oversize body, wrong method, unknown app', async () => {
    const t = mk();
    assert.deepEqual((await t.call('app-a', undefined, 'POST', { unlocked: 'yes' })).body, { error: 'invalid_unlocked' });
    assert.deepEqual((await t.call('app-a', undefined, 'POST', { declared: 1 })).body, { error: 'invalid_declared' });
    const bad = await t.call('app-a', undefined, 'POST', { overrides: { nope: 1, findsPerDay: -1 } }); assert.equal(bad.status, 400); assert.equal(bad.body.error, 'invalid_quotas'); assert.equal(bad.body.problems.length, 2);
    assert.deepEqual((await t.call('app-a', undefined, 'POST', {})).body, { error: 'nothing_to_set' });
    assert.equal((await t.call('app-a', undefined, 'POST', 'TOOBIG')).status, 413);
    assert.equal((await t.call('app-a', undefined, 'DELETE')).status, 405);
    assert.equal((await t.call('nope', undefined, 'GET')).status, 404);
    assert.equal((await t.call('app-a', 'whatever', 'GET')).status, 404);
});

test('ledger rollup: numbers only, bounded day range', async () => {
    const t = mk(); t.store.settings.set('app-a', { unlocked: true, overrides: {} });
    await t.svc.email({ appId: 'app-a', ip: '1.1.1.1', address: 'a@example.com' });
    const r = await t.call('app-a', 'ledger', 'GET', undefined, 'days=7');
    assert.equal(r.status, 200); assert.deepEqual(r.body.rows, [{ kind: 'verify_email', outcome: 'ok', calls: 1, billableUnits: 0, estCostMicros: 3900 }]); assert.equal(r.body.toDay, '2026-11-29'); assert.equal(r.body.fromDay, '2026-11-23');
    for (const q of ['days=0', 'days=91', 'days=x', 'days=1.5']) assert.equal((await t.call('app-a', 'ledger', 'GET', undefined, q)).status, 400, q);
    assert.equal((await t.call('app-a', 'ledger', 'POST')).status, 405);
});

test('operator suppression: platform-wide, reasons checked, nothing echoed', async () => {
    const t = mk();
    const r = await t.call('app-a', 'suppress', 'POST', { address: 'Sales@Example.com' }); assert.deepEqual(r, { status: 200, body: { ok: true } });
    assert.ok(t.store.suppressed.has(hashAddress(MK, 'sales@example.com')));
    assert.equal(JSON.stringify(r).includes('example.com'), false);
    assert.equal((await t.call('app-a', 'suppress', 'POST', { address: 'nope' })).status, 400);
    assert.deepEqual((await t.call('app-a', 'suppress', 'POST', { address: 'a@example.com', reason: 'because' })).body, { error: 'invalid_reason' });
    assert.equal((await t.call('app-a', 'suppress', 'GET')).status, 405);
});

test('mounted in the proxy admin API: needs the admin token, is 404 when the feature is off', async () => {
    const t = mk(); const TOKEN = 'admin-' + 'z'.repeat(40);
    const make = (verifyAdmin) => createAdmin({ token: TOKEN, appStore: fakeAppStore(), limiterStore: memoryStore(), baseDomain: 'vibebuild.cc', verifyAdmin });
    const on = make(createVerifyAdmin({ svc: t.svc, store: t.store, appStore: fakeAppStore() }));
    const req = (token) => ({ method: 'GET', pathname: '/admin/apps/app-a/verify', query: new URLSearchParams(), headers: token ? { authorization: `Bearer ${token}` } : {}, ip: '9.9.9.9', readBody: async () => ({ value: {} }) });
    assert.equal((await on(req(null))).status, 401); assert.equal((await on(req('wrong'))).status, 401);
    assert.equal((await on(req(TOKEN))).status, 200);
    assert.equal((await make(undefined)(req(TOKEN))).status, 404);
});
