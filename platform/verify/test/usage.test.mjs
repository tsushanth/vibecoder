import test from 'node:test';
import assert from 'node:assert/strict';
import { KINDS, kindForRoute, billableUnits, createUsage } from '../../vibe-proxy/usage.js';

test('the three verify routes have their own usage kinds in the daily rollup', async () => {
    assert.equal(kindForRoute('verify/email'), 'verify_email'); assert.equal(kindForRoute('verify/find'), 'verify_find'); assert.equal(kindForRoute('verify/report'), 'verify_report');
    assert.equal(kindForRoute('verify/export'), null); assert.equal(kindForRoute('verify/bulk'), null);
    for (const k of ['verify_email', 'verify_find', 'verify_report']) assert.ok(KINDS.includes(k) && /^[a-z_]{1,24}$/.test(k), k); // the usage_daily check constraint
    const rows = []; const u = createUsage({ sink: async (e) => rows.push(e) });
    await u.record({ appId: 'app-a', kind: 'verify_find', status: 429 }); await u.record({ appId: 'app-a', kind: 'verify_email', status: 200 });
    assert.deepEqual(rows.map((r) => [r.kind, r.calls, r.errors]), [['verify_find', 1, 1], ['verify_email', 1, 0]]);
});

test('verify calls count as requests, and nothing in the billing hook turns them into a charge', () => {
    const b = billableUnits({ verify_email: { calls: 3, errors: 1 }, verify_find: { calls: 2, errors: 0 } });
    assert.equal(b.requests, 5);
    assert.equal(Object.keys(b).some((k) => /price|cents|usd|charge/i.test(k)), false);
});
