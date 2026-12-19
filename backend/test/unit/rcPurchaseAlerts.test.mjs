import '../helpers/env.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { unappliedPurchase } from '../../services/revenueCat.js';
import { createRcEntitlementAudit } from '../../lib/rcEntitlementAudit.js';

test('unappliedPurchase: a store purchase or renewal that did not apply is flagged, except when a web entitlement already covers it', () => {
    for (const t of ['INITIAL_PURCHASE', 'RENEWAL', 'PRODUCT_CHANGE', 'UNCANCELLATION']) {
        assert.equal(unappliedPurchase(t, { outcome: 'applied' }), false);
        assert.equal(unappliedPurchase(t, { outcome: 'skipped', reason: 'other_active_source' }), false);
        for (const reason of ['unmapped_user', 'missing_expiry', 'unsupported_store', 'stale']) assert.equal(unappliedPurchase(t, { outcome: 'skipped', reason }), true, `${t} ${reason}`);
    }
    for (const t of ['CANCELLATION', 'EXPIRATION', 'TEST', 'BILLING_ISSUE']) assert.equal(unappliedPurchase(t, { outcome: 'skipped', reason: 'no_mobile_row' }), false);
});

test('daily audit: reports entitled users without a paid row; ignores covered, unentitled and failing lookups', async () => {
    const NOW = Date.parse('2026-12-20T00:00:00Z');
    const ents = { aaaaaaaa1: { active: true, tier: 'pro' }, bbbbbbbb2: { active: true, tier: 'pro' }, cccccccc3: { active: false } };
    const rows = { aaaaaaaa1: { tier: 'free', status: 'active' }, bbbbbbbb2: { tier: 'pro', status: 'active', expires_at: '2027-01-01T00:00:00Z' } };
    const reports = []; let since = null;
    const audit = createRcEntitlementAudit({
        listCandidates: async (s) => { since = s; return ['aaaaaaaa1', 'bbbbbbbb2', 'cccccccc3', 'dddddddd4', 'aaaaaaaa1', null]; },
        fetchEntitlement: async (id) => { if (id === 'dddddddd4') throw new Error('rc down'); return ents[id]; },
        readRow: async (id) => rows[id] || null,
        report: (msg, ctx) => reports.push([msg, ctx]), log: () => {}, now: () => NOW,
    });
    const r = await audit.runOnce();
    assert.equal(since, '2026-11-10T00:00:00.000Z');
    assert.equal(r.candidates, 4); assert.equal(r.checked, 3); assert.equal(r.errors, 1);
    assert.deepEqual(r.missing, [{ user: 'aaaaaaaa', tier: 'pro', rowTier: 'free', rowStatus: 'active' }]);
    assert.equal(reports.length, 1); assert.equal(reports[0][1].users, 'aaaaaaaa');
});

test('daily audit: nothing to report -> no report', async () => {
    const reports = [];
    const audit = createRcEntitlementAudit({ listCandidates: async () => [], fetchEntitlement: async () => ({ active: false }), readRow: async () => null, report: (m) => reports.push(m), log: () => {} });
    assert.deepEqual((await audit.runOnce()).missing, []); assert.equal(reports.length, 0);
});
