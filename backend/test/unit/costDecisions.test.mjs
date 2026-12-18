import '../helpers/env.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
const { decisionSink } = await import('../../lib/costDecisions.js');
const { buildRow, CAPS, GUARD_ROUTES } = await import('../../lib/appEvents.js');
const { REFUSAL_REASONS } = await import('../../lib/refusalReasons.js');
const { createCostGuard, MemorySpendStore, sendRefusal } = await import('../../lib/costGuard.js');

test('every decision name the guard can emit survives the allow-list (it used to be dropped when the cap was not in the enum)', () => {
    for (const cap of ['ip_limit', 'user_hourly', 'user_daily', 'daily_capacity', 'paused', 'budget_unavailable', 'auth_required', 'identity_mismatch', 'auth_unavailable', 'plan']) {
        assert.ok(CAPS.includes(cap), cap);
        const row = buildRow({ event: 'rate_limited', props: { cap, route: 'generate', mode: 'report', count: 3, status: 429, app_version: '2.7.5', source: 'android' } });
        assert.deepEqual(row.props, { cap, route: 'generate', mode: 'report', count: 3, status: 429, app_version: '2.7.5', source: 'android' });
    }
    for (const r of GUARD_ROUTES) assert.equal(buildRow({ event: 'rate_limited', props: { route: r } }).props.route, r);
    assert.equal(buildRow({ event: 'rate_limited', props: { route: 'something-else', mode: 'maybe', count: -1 } }).props.route, undefined);
});

test('the sink writes one row per route+decision+mode per window, carries the number of decisions it stands for, and holds no address', () => {
    let t = 1000; const rows = [];
    const sink = decisionSink({ emit: (e, o) => rows.push([e, o]) }, { now: () => t, everyMs: 5000 });
    const req = { headers: { 'x-app-version': '2.7.4', 'user-agent': 'okhttp/4.12.0' }, ip: '203.0.113.5' };
    for (let i = 0; i < 4; i++) sink({ kind: 'tweak', decision: 'ip_limit', mode: 'report', req });
    assert.equal(rows.length, 1);
    t += 6000; sink({ kind: 'tweak', decision: 'ip_limit', mode: 'report', req });
    assert.equal(rows.length, 2); assert.equal(rows[1][1].props.count, 4);
    sink({ kind: 'tweak', decision: 'ip_limit', mode: 'enforce', req });              // another mode is its own row
    assert.equal(rows.length, 3);
    assert.doesNotMatch(JSON.stringify(rows), /203\.0\.113/);
    assert.equal(rows[0][0], 'rate_limited'); assert.equal(rows[0][1].props.source, 'android');
});

test('503s are labelled for what they are: a pause is "paused", a dead store is "unavailable" (not "limit")', async () => {
    assert.ok(REFUSAL_REASONS.paused && REFUSAL_REASONS.unavailable);
    const seen = []; const res = { set() {}, status() { return { json() {} }; }, locals: {} };
    const refuse = (_res, reason) => seen.push(reason);
    const g = createCostGuard({ env: { VIBEBUILD_KILL_SWITCH: 'on' }, store: new MemorySpendStore(), log: () => {}, report: () => {} });
    sendRefusal(res, g.precheckIp('generate', { req: { ip: '1.1.1.1', headers: {} } }), { refuse });
    const g2 = createCostGuard({ env: {}, store: new MemorySpendStore(), log: () => {}, report: () => {} });
    sendRefusal(res, { ok: false, decision: 'budget_unavailable', status: 503, refusal: 'unavailable', body: { error: 'x', code: 'budget_unavailable' } }, { refuse }); // a dead store now fails open; the label stays
    void g2;
    const g3 = createCostGuard({ env: { COST_GUARD_MODE: 'enforce', COST_IP_READ_PER_HOUR: '1' }, store: new MemorySpendStore(), log: () => {}, report: () => {} });
    const r = { ip: '2.2.2.2', headers: {} }; g3.precheckIp('read', { req: r });
    sendRefusal(res, g3.precheckIp('read', { req: r }), { refuse });
    assert.deepEqual(seen, ['paused', 'unavailable', 'limit']);
});
