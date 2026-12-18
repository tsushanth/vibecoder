import test from 'node:test';
import assert from 'node:assert/strict';
import { purgeAppData, removeCustomDomains, appDataPurgeOn } from '../../lib/appDataPurge.js';

const proxy = (fn) => ({ configured: true, purgeApp: fn });
const quiet = () => {};

test('the switch is on only for exactly "on"', () => {
    assert.equal(appDataPurgeOn({}), false); assert.equal(appDataPurgeOn({ APP_DATA_PURGE: 'true' }), false); assert.equal(appDataPurgeOn({ APP_DATA_PURGE: 'on' }), true);
});

test('off, or no proxy: nothing is called', async () => {
    let n = 0; const p = proxy(async () => { n++; });
    assert.equal((await purgeAppData(['a-app'], p, { on: false, log: quiet })).skipped, true);
    assert.equal((await purgeAppData(['a-app'], { configured: false, purgeApp: async () => { n++; } }, { on: true, log: quiet })).skipped, true);
    assert.equal(n, 0);
});

test('on: each valid, distinct name is purged once; invalid names are ignored; an unknown app counts as done; other failures are counted', async () => {
    const seen = [];
    const p = proxy(async (id) => { seen.push(id); if (id === 'gone') throw Object.assign(new Error('x'), { code: 'unknown_app' }); if (id === 'bad-one') throw Object.assign(new Error('x'), { code: 'files_not_removed' }); });
    const out = await purgeAppData(['ok-app', 'ok-app', 'gone', 'bad-one', 'Bad Name', '', null, '../x'], p, { on: true, log: quiet });
    assert.deepEqual(seen, ['ok-app', 'gone', 'bad-one']);
    assert.deepEqual(out, { total: 3, failed: 1, skipped: false });
});

test('custom domains: removed per deployment with the stored owner; a failed lookup or removal is reported; off does nothing', async () => {
    const db = (rows, error = null) => ({ from: () => ({ select: () => ({ in: async () => ({ data: rows, error }) }) }) });
    const got = [];
    const out = await removeCustomDomains({ db: db([{ deployment_id: 'd1', user_id: 'u1' }, { deployment_id: 'd2', user_id: 'u2' }]), deploymentIds: ['d1', 'd2'], removeDomain: async (d, u) => { got.push([d, u]); if (d === 'd2') throw new Error('x'); }, on: true, log: quiet });
    assert.deepEqual(got, [['d1', 'u1'], ['d2', 'u2']]); assert.deepEqual(out, { total: 2, failed: 1, skipped: false });
    assert.equal((await removeCustomDomains({ db: db(null, { code: 'x' }), deploymentIds: ['d1'], removeDomain: async () => {}, on: true, log: quiet })).failed, 1);
    assert.equal((await removeCustomDomains({ db: db([]), deploymentIds: ['d1'], removeDomain: async () => { throw new Error('no'); }, on: false, log: quiet })).skipped, true);
});
