import '../helpers/env.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
const { createCostGuard, createCostStats, MemorySpendStore } = await import('../../lib/costGuard.js');
const { usageMeterEnabled } = await import('../../lib/usageMeterFlag.js');

// When VIBEBUILD_USAGE_METER is on, a 429 from the guard also carries `resetsAt` (ISO time) so the app can say WHEN the limit lifts.
// With the flag off the bodies are exactly what they were.

const T0 = Date.UTC(2026, 10, 28, 12, 0, 0);
const mk = (env = {}) => {
    let t = T0;
    const store = new MemorySpendStore();
    const g = createCostGuard({ env: { COST_GUARD_MODE: 'enforce', VIBEBUILD_BUDGET_MODE: 'enforce', COST_ESTABLISHED_RESERVE: '0', ...env }, store, now: () => t, report: () => {}, log: () => {}, stats: createCostStats({ now: () => t, log: () => {} }) });
    return { g, advance: (ms) => { t += ms; } };
};
const req = (ip = '1.1.1.1') => ({ ip, headers: {} });

test('usageMeterEnabled: off unless explicitly on', () => {
    for (const v of [undefined, '', '0', 'false', 'off', 'no', 'maybe']) assert.equal(usageMeterEnabled({ VIBEBUILD_USAGE_METER: v }), false, String(v));
    for (const v of ['1', 'on', 'true', 'yes', ' ON ']) assert.equal(usageMeterEnabled({ VIBEBUILD_USAGE_METER: v }), true, v);
    assert.equal(usageMeterEnabled({}), false);
});

test('flag OFF: refusal bodies are exactly {error, code}, no resetsAt', async () => {
    const { g } = mk({ COST_USER_GENERATE_PER_HOUR: '1', COST_USER_RETRY_PER_DAY: '1', COST_USER_RETRY_PER_HOUR: '500', VIBEBUILD_DAILY_BUDGET_USD: '0.10' });
    g.precheck('generate', { req: req(), userId: 'u1', established: true });
    const hourly = g.precheck('generate', { req: req(), userId: 'u1', established: true });
    assert.deepEqual(Object.keys(hourly.body).sort(), ['code', 'error']);
    g.precheck('retry', { req: req('2.2.2.2'), userId: 'u2', established: true });
    const daily = g.precheck('retry', { req: req('2.2.2.3'), userId: 'u2', established: true });
    assert.equal(daily.body.code, 'user_daily'); assert.deepEqual(Object.keys(daily.body).sort(), ['code', 'error']);
    await g.book('generate');
    const cap = await g.book('generate');
    assert.equal(cap.body.code, 'daily_capacity'); assert.deepEqual(Object.keys(cap.body).sort(), ['code', 'error']);
});

test('flag ON: daily refusals say the next UTC midnight', async () => {
    const midnight = new Date(Date.UTC(2026, 10, 29)).toISOString();
    const { g } = mk({ VIBEBUILD_USAGE_METER: '1', COST_USER_RETRY_PER_DAY: '1', COST_USER_RETRY_PER_HOUR: '500', VIBEBUILD_DAILY_BUDGET_USD: '0.10' });
    g.precheck('retry', { req: req('2.2.2.2'), userId: 'u2', established: true });
    const daily = g.precheck('retry', { req: req('2.2.2.3'), userId: 'u2', established: true });
    assert.equal(daily.status, 429); assert.equal(daily.body.code, 'user_daily'); assert.equal(daily.body.resetsAt, midnight);
    await g.book('generate');
    const cap = await g.book('generate');
    assert.equal(cap.status, 429); assert.equal(cap.body.code, 'daily_capacity'); assert.equal(cap.body.resetsAt, midnight);
});

test('flag ON: an hourly person limit says when the oldest call in the hour leaves the window', () => {
    const { g, advance } = mk({ VIBEBUILD_USAGE_METER: 'on', COST_USER_GENERATE_PER_HOUR: '2' });
    g.precheck('generate', { req: req(), userId: 'u1', established: true });                // t0
    advance(10 * 60_000);
    g.precheck('generate', { req: req(), userId: 'u1', established: true });                // t0 + 10 min
    advance(5 * 60_000);
    const r = g.precheck('generate', { req: req(), userId: 'u1', established: true });      // t0 + 15 min: refused
    assert.equal(r.body.code, 'user_hourly');
    assert.equal(r.body.resetsAt, new Date(T0 + 60 * 60_000).toISOString());
});

test('flag ON: an address limit (strict window, then the unproved baseline) says when it lifts too', () => {
    const { g } = mk({ VIBEBUILD_USAGE_METER: '1', COST_IP_BUILDS_PER_HOUR: '1', COST_IP_LOOKUP_PER_HOUR: '1000' });
    assert.ok(g.precheck('generate', { req: req('3.3.3.3'), userId: null }).ok);
    const r = g.precheck('generate', { req: req('3.3.3.3'), userId: null });
    assert.equal(r.ok, false); assert.equal(r.body.code, 'ip_limit');
    assert.equal(r.body.resetsAt, new Date(T0 + 60 * 60_000).toISOString());
    // the ideas window (no identity) is a phase-1 refusal
    const m = mk({ VIBEBUILD_USAGE_METER: '1', COST_IP_IDEAS_PER_HOUR: '1' });
    assert.ok(m.g.precheck('ideas', { req: req('4.4.4.4') }).ok);
    const i = m.g.precheck('ideas', { req: req('4.4.4.4') });
    assert.equal(i.body.code, 'ip_limit'); assert.equal(i.body.resetsAt, new Date(T0 + 60 * 60_000).toISOString());
});

test('flag ON never adds resetsAt to a 503 (pause, store down): those are not limits that lift on a clock', async () => {
    const { g } = mk({ VIBEBUILD_USAGE_METER: '1', VIBEBUILD_KILL_SWITCH: 'on' });
    const r = await g.book('generate');
    assert.equal(r.status, 503); assert.equal('resetsAt' in r.body, false);
});
