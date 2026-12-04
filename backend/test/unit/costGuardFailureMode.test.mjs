import '../helpers/env.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
const { costConfig, createCostGuard, createCostStats, MemorySpendStore, _setWarnLog } = await import('../../lib/costGuard.js');
const { CAPS } = await import('../../lib/appEvents.js');
const { decisionSink } = await import('../../lib/costDecisions.js');

// What enforce mode does when the budget store cannot be read: VIBEBUILD_BUDGET_FAILURE_MODE = closed (default, refuse) | open (allow, book nothing).

const clock = (t = Date.UTC(2026, 10, 28, 12)) => ({ now: () => t, advance: (ms) => { t += ms; } });
const mk = (env = {}, extra = {}) => {
    const c = clock();
    const reports = []; const lines = [];
    const store = extra.store ?? new MemorySpendStore();
    const g = createCostGuard({
        env: { COST_GUARD_MODE: 'enforce', VIBEBUILD_BUDGET_MODE: 'enforce', COST_ESTABLISHED_RESERVE: '0', ...env },
        store, now: c.now,
        report: (flow, e, ctx) => reports.push({ flow, msg: e.message, ctx }),
        log: (l) => lines.push(l),
        stats: createCostStats({ now: c.now, log: () => {} }),
        ...(extra.guard || {}),
    });
    return { g, c, store, reports, lines };
};

test('config: the failure mode defaults to closed; only open opens; anything else stays closed (and says so once)', () => {
    const warns = []; _setWarnLog((m) => warns.push(m));
    assert.equal(costConfig({}).budgetFailure, 'closed');
    assert.equal(costConfig({ VIBEBUILD_BUDGET_FAILURE_MODE: '' }).budgetFailure, 'closed');
    assert.equal(costConfig({ VIBEBUILD_BUDGET_FAILURE_MODE: 'closed' }).budgetFailure, 'closed');
    assert.equal(costConfig({ VIBEBUILD_BUDGET_FAILURE_MODE: 'open' }).budgetFailure, 'open');
    assert.equal(costConfig({ VIBEBUILD_BUDGET_FAILURE_MODE: ' Open ' }).budgetFailure, 'open');
    assert.equal(warns.length, 0);
    for (const bad of ['opne', 'true', '1', 'off', 'allow']) assert.equal(costConfig({ VIBEBUILD_BUDGET_FAILURE_MODE: bad }).budgetFailure, 'closed', bad);
    assert.equal(warns.length, 5); assert.match(warns[0], /VIBEBUILD_BUDGET_FAILURE_MODE/);
    costConfig({ VIBEBUILD_BUDGET_FAILURE_MODE: 'opne' }); assert.equal(warns.length, 5, 'one warning per distinct bad value');
    _setWarnLog((m) => console.warn(m));
});

test('config: the alert window is in minutes, clamped, default 30', () => {
    assert.equal(costConfig({}).budgetFailureAlertMs, 30 * 60_000);
    assert.equal(costConfig({ COST_BUDGET_FAILURE_ALERT_MINUTES: '5' }).budgetFailureAlertMs, 5 * 60_000);
    assert.equal(costConfig({ COST_BUDGET_FAILURE_ALERT_MINUTES: '0' }).budgetFailureAlertMs, 60_000);
    assert.equal(costConfig({ COST_BUDGET_FAILURE_ALERT_MINUTES: '999999' }).budgetFailureAlertMs, 1440 * 60_000);
    assert.equal(costConfig({ COST_BUDGET_FAILURE_ALERT_MINUTES: 'soon' }).budgetFailureAlertMs, 30 * 60_000);
});

test('closed (default and explicit): enforce still refuses with 503 budget_unavailable when the store cannot be read (unchanged)', async () => {
    for (const env of [{}, { VIBEBUILD_BUDGET_FAILURE_MODE: 'closed' }]) {
        const store = new MemorySpendStore(); store.failing = true;
        const { g, reports } = mk(env, { store });
        const r = await g.book('generate');
        assert.equal(r.ok, false); assert.equal(r.status, 503); assert.equal(r.body.code, 'budget_unavailable');
        assert.equal(reports[0].flow, 'capacity:vibebuild_budget_store');
        assert.equal(g.stats.snapshot().totals.budget_unavailable, 1);
    }
});

test('open: enforce allows the call, books nothing, logs, and the returned handle is safe to use', async () => {
    const store = new MemorySpendStore(); store.failing = true;
    const { g, lines, reports } = mk({ VIBEBUILD_BUDGET_FAILURE_MODE: 'open' }, { store });
    const r = await g.book('generate');
    assert.equal(r.ok, true);
    await r.attach('p1'); await r.release(); await r.release();                       // no throw, no store call that could fail loudly
    assert.equal(store.holds.size, 0);
    store.failing = false;
    assert.equal((await store.get('2026-11-28')).booked, 0, 'nothing was booked');
    assert.equal(g.stats.snapshot().totals.budget_unavailable_open, 1);
    assert.equal(g.stats.snapshot().totals.budget_unavailable, undefined, 'it is not counted as a refusal');
    assert.ok(lines.some((l) => /budget store unusable/.test(l) && /allowing/.test(l) && /open/.test(l)), lines.join('|'));
    assert.equal(reports.length, 1);
    assert.equal(reports[0].flow, 'capacity:vibebuild_budget_store_open');
    assert.equal(reports[0].ctx.failure_mode, 'open');
});

test('open: the alert and the explicit log line come once per window per machine, then again after the window', async () => {
    const store = new MemorySpendStore(); store.failing = true;
    const { g, c, reports, lines } = mk({ VIBEBUILD_BUDGET_FAILURE_MODE: 'open', COST_BUDGET_FAILURE_ALERT_MINUTES: '10' }, { store });
    for (let i = 0; i < 25; i++) assert.equal((await g.book(i % 2 ? 'tweak' : 'generate')).ok, true);
    assert.equal(reports.length, 1);
    assert.equal(lines.filter((l) => /budget store unusable/.test(l)).length, 1);
    c.advance(9 * 60_000);
    await g.book('generate'); assert.equal(reports.length, 1);
    c.advance(2 * 60_000);
    await g.book('generate'); assert.equal(reports.length, 2);
    assert.equal(g.stats.snapshot().totals.budget_unavailable_open, 27);
});

test('open: every kind that books is allowed, including the ones without a price (apk, save, fork)', async () => {
    const store = new MemorySpendStore(); store.failing = true;
    const { g } = mk({ VIBEBUILD_BUDGET_FAILURE_MODE: 'open' }, { store });
    for (const k of ['generate', 'retry', 'tweak', 'plan', 'ideas', 'revert', 'apk', 'save', 'fork']) assert.equal((await g.book(k)).ok, true, k);
});

test('open changes ONLY the unreadable case: a readable store still books, refuses at the ceiling and honours the pause', async () => {
    const { g, store } = mk({ VIBEBUILD_BUDGET_FAILURE_MODE: 'open', VIBEBUILD_DAILY_BUDGET_USD: '0.10' });
    assert.equal((await g.book('generate')).ok, true);
    const full = await g.book('generate');
    assert.equal(full.ok, false); assert.equal(full.body.code, 'daily_capacity');
    store.paused = true;
    const paused = await g.book('save');
    assert.equal(paused.ok, false); assert.equal(paused.body.code, 'paused');
    assert.equal(g.stats.snapshot().totals.budget_unavailable_open, undefined);
});

test('open: the kill switch is still absolute, and the in-memory windows still apply', async () => {
    const store = new MemorySpendStore(); store.failing = true;
    const killed = mk({ VIBEBUILD_BUDGET_FAILURE_MODE: 'open', VIBEBUILD_KILL_SWITCH: 'on' }, { store });
    const r = await killed.g.book('generate');
    assert.equal(r.ok, false); assert.equal(r.body.code, 'paused');
    const { g } = mk({ VIBEBUILD_BUDGET_FAILURE_MODE: 'open', COST_USER_GENERATE_PER_HOUR: '2' }, { store });
    const req = { ip: '1.1.1.1', headers: {} };
    assert.equal(g.precheck('generate', { req, userId: 'u1', established: true }).ok, true);
    assert.equal(g.precheck('generate', { req, userId: 'u1', established: true }).ok, true);
    const third = g.precheck('generate', { req, userId: 'u1', established: true });
    assert.equal(third.ok, false); assert.equal(third.body.code, 'user_hourly');
});

test('open in report or off budget mode changes nothing (report already allows; off never reads the store)', async () => {
    const store = new MemorySpendStore(); store.failing = true;
    const report = mk({ VIBEBUILD_BUDGET_MODE: 'report', VIBEBUILD_BUDGET_FAILURE_MODE: 'open' }, { store });
    assert.equal((await report.g.book('generate')).ok, true);
    assert.equal(report.g.stats.snapshot().totals.would_budget_unavailable, 1);
    assert.equal(report.g.stats.snapshot().totals.budget_unavailable_open, undefined);
    const off = mk({ VIBEBUILD_BUDGET_MODE: 'off', VIBEBUILD_BUDGET_FAILURE_MODE: 'open' }, { store });
    assert.equal((await off.g.book('generate')).ok, true);
    assert.equal(off.reports.length, 0);
});

test('open: with no store wired at all, calls are allowed and the log names the cause (the setting is for outages, not for a missing database setting)', async () => {
    const lines = []; const reports = [];
    const g = createCostGuard({ env: { VIBEBUILD_BUDGET_MODE: 'enforce', VIBEBUILD_BUDGET_FAILURE_MODE: 'open' }, log: (l) => lines.push(l), report: (f, e) => reports.push(f) });
    assert.equal((await g.book('generate')).ok, true);
    assert.match(lines.join('\n'), /no spend store configured/);
    assert.deepEqual(reports, ['capacity:vibebuild_budget_store_open']);
});

test('the snapshot says which failure mode is set', async () => {
    assert.equal((await mk({}).g.snapshot()).budgetFailureMode, 'closed');
    assert.equal((await mk({ VIBEBUILD_BUDGET_FAILURE_MODE: 'open' }).g.snapshot()).budgetFailureMode, 'open');
});

test('the persisted decision for an open pass-through is an allowed cap value, written as an enforce-mode row with a 200 status', async () => {
    assert.ok(CAPS.includes('budget_unavailable_open'));
    const rows = [];
    const sink = decisionSink({ emit: (name, o) => rows.push({ name, ...o }) });
    const store = new MemorySpendStore(); store.failing = true;
    const { g } = mk({ VIBEBUILD_BUDGET_FAILURE_MODE: 'open' }, { store });
    g.setDecisionSink(sink);
    await g.book('generate', { req: { headers: {}, ip: '1.1.1.1' } });
    assert.equal(rows.length, 1);
    assert.equal(rows[0].name, 'rate_limited');
    assert.equal(rows[0].props.cap, 'budget_unavailable_open');
    assert.equal(rows[0].props.mode, 'enforce');
    assert.equal(rows[0].props.status, 200);
    assert.equal(rows[0].props.route, 'generate');
});
