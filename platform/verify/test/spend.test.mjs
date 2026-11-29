import test from 'node:test';
import assert from 'node:assert/strict';
import { createSpendGuard, SPEND_KEY } from '../spend.js';
import { loadVerifyConfig } from '../config.js';
import { memoryStore, fakeClock } from './fakes.mjs';

const mk = (env = {}, { store = memoryStore(), clock = fakeClock() } = {}) => {
    const cfg = loadVerifyConfig({ VERIFY_ENABLED: 'true', ...env }); const logs = [];
    const g = createSpendGuard({ getConfig: () => cfg, limiterStore: store, now: clock.now, log: (m) => logs.push(m) });
    return { g, store, clock, cfg, logs };
};
const day = (clock) => new Date(clock.now()).toISOString().slice(0, 10);

test('report mode (a dry run: VERIFY_BUDGET_MODE=report) books the estimate and never refuses for money, even past the ceiling', async () => {
    const t = mk({ VERIFY_BUDGET_MODE: 'report', VERIFY_DAILY_BUDGET_USD: '0.01' });
    const a = await t.g.book({ kind: 'find', micros: 8_000 }); const b = await t.g.book({ kind: 'find', micros: 8_000 });
    assert.equal(a.ok, true); assert.equal(b.ok, true);                                  // 16,000 > 10,000 ceiling, still allowed
    assert.equal(await t.store.get(SPEND_KEY(day(t.clock))), 16_000);
    const s = await t.g.snapshot();
    assert.equal(s.mode, 'report'); assert.equal(s.decisions.would_capacity, 1); assert.equal(s.decisions.allowed, 1); assert.equal(s.bookedMicros, 16_000);
    assert.ok(t.logs.some((l) => /would_capacity/.test(l)));
});

test('enforce mode refuses what would pass the ceiling and gives the booking back', async () => {
    const t = mk({ VERIFY_BUDGET_MODE: 'enforce', VERIFY_DAILY_BUDGET_USD: '0.01' });
    assert.equal((await t.g.book({ kind: 'find', micros: 8_000 })).ok, true);
    const r = await t.g.book({ kind: 'find', micros: 8_000 });
    assert.deepEqual(r, { ok: false, reason: 'capacity' });
    assert.equal(await t.store.get(SPEND_KEY(day(t.clock))), 8_000);
});

test('the default mode is enforce with a low ceiling (a service that pays a vendor per call does not start in report-only)', async () => {
    const t = mk(); assert.equal(t.cfg.budgetMode, 'enforce');
    assert.equal((await t.g.book({ kind: 'find', micros: 400_000 })).ok, true);
    assert.deepEqual(await t.g.book({ kind: 'find', micros: 400_000 }), { ok: false, reason: 'capacity' });
});

test('adjust replaces the up-front estimate with the actual, once, never more than was booked', async () => {
    const t = mk();
    const b = await t.g.book({ kind: 'find', micros: 25_000 });
    await b.adjust(10_900); await b.adjust(0);
    assert.equal(await t.store.get(SPEND_KEY(day(t.clock))), 10_900);
    const c = await t.g.book({ kind: 'verify_email', micros: 3_900 }); await c.adjust(999_999);
    assert.equal(await t.store.get(SPEND_KEY(day(t.clock))), 14_800);
    const d = await t.g.book({ kind: 'verify_email', micros: 3_900 }); await d.adjust(0);
    assert.equal(await t.store.get(SPEND_KEY(day(t.clock))), 14_800);
});

test('the counter is per UTC day', async () => {
    const t = mk();
    await t.g.book({ kind: 'verify_email', micros: 3_900 });
    t.clock.advance(24 * 3600 * 1000);
    await t.g.book({ kind: 'verify_email', micros: 3_900 });
    assert.equal(await t.store.get(SPEND_KEY(day(t.clock))), 3_900);
});

test('kill switch: no booking and no provider call in any mode; a typo counts as on', async () => {
    for (const env of [{ VERIFY_KILL_SWITCH: '1' }, { VERIFY_KILL_SWITCH: 'stoppp' }, { VERIFY_KILL_SWITCH: 'on', VERIFY_BUDGET_MODE: 'off' }, { VERIFY_KILL_SWITCH: 'on', VERIFY_BUDGET_MODE: 'report' }]) {
        const t = mk(env);
        assert.deepEqual(await t.g.book({ kind: 'find', micros: 1000 }), { ok: false, reason: 'paused' });
        assert.equal(await t.store.get(SPEND_KEY(day(t.clock))), 0);
    }
});

test('mode off books nothing but still allows the call', async () => {
    const t = mk({ VERIFY_BUDGET_MODE: 'off' });
    const b = await t.g.book({ kind: 'find', micros: 25_000 });
    assert.equal(b.ok, true); assert.equal(b.booked, 0); assert.equal(await t.store.get(SPEND_KEY(day(t.clock))), 0);
});

test('a broken store never blocks the app: report mode allows (and says so), enforce mode skips the provider call', async () => {
    const broken = { async add() { throw new Error('db down'); }, async get() { throw new Error('db down'); } };
    let t = mk({ VERIFY_BUDGET_MODE: 'report' }, { store: broken });
    assert.equal((await t.g.book({ kind: 'find', micros: 1000 })).ok, true);
    assert.ok(t.logs.some((l) => /store unusable.*allowing/.test(l)));
    t = mk({ VERIFY_BUDGET_MODE: 'enforce' }, { store: broken });
    assert.deepEqual(await t.g.book({ kind: 'find', micros: 1000 }), { ok: false, reason: 'unavailable' });
    assert.equal((await t.g.snapshot()).bookedMicros, null);
});
