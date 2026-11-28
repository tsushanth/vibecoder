import '../helpers/env.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
const { costConfig, killSwitchOn, createCostGuard, createCostStats, MemorySpendStore, createSupabaseSpendStore, HARD_CEILING_USD, PRICE_FLOOR_USD, toMicro } = await import('../../lib/costGuard.js');

const clock = (t = Date.UTC(2026, 10, 28, 12)) => ({ now: () => t, advance: (ms) => { t += ms; } });
const mk = (env = {}, extra = {}) => {
    const c = clock();
    const reports = [];
    const store = extra.store ?? new MemorySpendStore();
    const g = createCostGuard({ env, store, now: c.now, report: (flow, e, ctx) => reports.push({ flow, msg: e.message, ctx }), log: () => {}, stats: createCostStats({ now: c.now, log: () => {} }) });
    return { g, c, store, reports };
};
const req = (ip = '1.1.1.1') => ({ ip, headers: {} });

test('config: the ceiling can only be lowered; garbage falls back to the code ceiling, never to unlimited', () => {
    assert.equal(costConfig({}).ceilingUsd, HARD_CEILING_USD);
    assert.equal(costConfig({ VIBEBUILD_DAILY_BUDGET_USD: '3' }).ceilingUsd, 3);
    assert.equal(costConfig({ VIBEBUILD_DAILY_BUDGET_USD: '9999' }).ceilingUsd, HARD_CEILING_USD);
    assert.equal(costConfig({ VIBEBUILD_DAILY_BUDGET_USD: 'lots' }).ceilingUsd, HARD_CEILING_USD);
    assert.equal(costConfig({ VIBEBUILD_DAILY_BUDGET_USD: '-4' }).ceilingUsd, 0);
});

test('config: booked prices can only be raised above the floor', () => {
    assert.equal(costConfig({}).prices.generate, toMicro(PRICE_FLOOR_USD.generate));
    assert.equal(costConfig({ VIBEBUILD_PRICE_GENERATE_USD: '0' }).prices.generate, toMicro(PRICE_FLOOR_USD.generate));
    assert.equal(costConfig({ VIBEBUILD_PRICE_GENERATE_USD: '0.0001' }).prices.generate, toMicro(PRICE_FLOOR_USD.generate));
    assert.equal(costConfig({ VIBEBUILD_PRICE_GENERATE_USD: '0.2' }).prices.generate, toMicro(0.2));
    assert.equal(costConfig({ VIBEBUILD_PRICE_GENERATE_USD: 'x' }).prices.generate, toMicro(PRICE_FLOOR_USD.generate));
});

test('config: modes default as documented and a typo never switches protection off', () => {
    assert.equal(costConfig({}).mode, 'enforce');
    assert.equal(costConfig({}).budgetMode, 'report');
    assert.equal(costConfig({ COST_GUARD_MODE: 'off' }).mode, 'off');
    assert.equal(costConfig({ COST_GUARD_MODE: 'Report' }).mode, 'report');
    assert.equal(costConfig({ COST_GUARD_MODE: 'enforced' }).mode, 'enforce');
    assert.equal(costConfig({ VIBEBUILD_BUDGET_MODE: 'enforced' }).budgetMode, 'enforce');
});

test('config: numeric limits are clamped into their range', () => {
    const c = costConfig({ COST_IP_BUILDS_PER_HOUR: '0', COST_IP_BUILDS_PER_DAY: '99999999', COST_USER_GENERATE_PER_HOUR: 'abc', COST_IP_LLM_PER_HOUR: '7.9' });
    assert.equal(c.ip.buildHourly, 1); assert.equal(c.ip.buildDaily, 10000); assert.equal(c.userHourly.generate, 30); assert.equal(c.ip.llmHourly, 7);
});

test('kill switch: unset and the explicit off words run; anything else stops (fails closed)', () => {
    for (const v of [undefined, '', '0', 'false', 'off', 'No', ' OFF ']) assert.equal(killSwitchOn(v), false, String(v));
    for (const v of ['1', 'on', 'true', 'yes', 'maybe', 'of', 'stop']) assert.equal(killSwitchOn(v), true, v);
});

test('kill switch refuses with 503 even when the guard mode is off or report', async () => {
    for (const mode of ['off', 'report', 'enforce']) {
        const { g } = mk({ COST_GUARD_MODE: mode, VIBEBUILD_KILL_SWITCH: 'on' });
        const p = g.precheck('generate', { req: req(), userId: 'u1' });
        assert.equal(p.ok, false); assert.equal(p.status, 503); assert.equal(p.body.code, 'paused'); assert.equal(p.retryAfter, 600);
        const b = await g.book('generate');
        assert.equal(b.ok, false); assert.equal(b.status, 503);
    }
});

test('per-IP window: the cap refuses with 429 and a plain sentence; another address is unaffected; the window slides', () => {
    const { g, c } = mk({ COST_IP_BUILDS_PER_HOUR: '3' });
    const hit = (ip, user) => g.precheck('generate', { req: req(ip), userId: user });
    assert.ok(hit('9.9.9.9', 'a').ok); assert.ok(hit('9.9.9.9', 'b').ok); assert.ok(hit('9.9.9.9', 'c').ok);
    const r = hit('9.9.9.9', 'd'); // a fresh user id from the same address does not get a fresh allowance
    assert.equal(r.ok, false); assert.equal(r.status, 429); assert.equal(r.body.code, 'ip_limit'); assert.match(r.body.error, /^[\x20-\x7e]+$/);
    assert.ok(hit('8.8.8.8', 'a').ok);
    c.advance(61 * 60_000);
    assert.ok(hit('9.9.9.9', 'e').ok);
});

test('per-IP daily cap on builds, reset at the UTC day boundary', () => {
    const { g, c } = mk({ COST_IP_BUILDS_PER_DAY: '2', COST_IP_BUILDS_PER_HOUR: '100' });
    const hit = () => g.precheck('tweak', { req: req('7.7.7.7'), userId: null });
    assert.ok(hit().ok); assert.ok(hit().ok);
    assert.equal(hit().ok, false);
    c.advance(13 * 3_600_000); // 12:00 + 13 h = next UTC day
    assert.ok(hit().ok);
});

test('per-person window is keyed on the id given, per kind, and release() takes the slot back', () => {
    const { g } = mk({ COST_USER_GENERATE_PER_HOUR: '2', COST_IP_BUILDS_PER_HOUR: '1000' });
    const a = g.precheck('generate', { req: req('1.2.3.4'), userId: 'u1' });
    assert.ok(a.ok); assert.ok(g.precheck('generate', { req: req('1.2.3.5'), userId: 'u1' }).ok);
    const third = g.precheck('generate', { req: req('1.2.3.6'), userId: 'u1' });
    assert.equal(third.ok, false); assert.equal(third.body.code, 'user_hourly');
    a.release();
    assert.ok(g.precheck('generate', { req: req('1.2.3.7'), userId: 'u1' }).ok);
    assert.ok(g.precheck('generate', { req: req('1.2.3.8'), userId: 'u2' }).ok); // another person is separate
});

test('a refused precheck gives back what it already took (an IP slot is not burned by a person-level refusal)', () => {
    const { g } = mk({ COST_USER_GENERATE_PER_HOUR: '1', COST_IP_BUILDS_PER_HOUR: '2' });
    assert.ok(g.precheck('generate', { req: req('5.5.5.5'), userId: 'u1' }).ok);
    assert.equal(g.precheck('generate', { req: req('5.5.5.5'), userId: 'u1' }).ok, false); // refused by the person window
    assert.ok(g.precheck('generate', { req: req('5.5.5.5'), userId: 'u2' }).ok);           // the IP still had its second slot
});

test('internal callers (our own bot over loopback) skip the IP window but not the person window', () => {
    const { g } = mk({ COST_IP_BUILDS_PER_HOUR: '1', COST_USER_GENERATE_PER_HOUR: '2' });
    const lo = { ip: '127.0.0.1', headers: {} };
    assert.ok(g.precheck('generate', { req: lo, userId: 'tg_1', internal: true }).ok);
    assert.ok(g.precheck('generate', { req: lo, userId: 'tg_2', internal: true }).ok);
    assert.ok(g.precheck('generate', { req: lo, userId: 'tg_1', internal: true }).ok);
    assert.equal(g.precheck('generate', { req: lo, userId: 'tg_1', internal: true }).ok, false);
});

test('unverified callers on LLM routes get the small per-IP allowance; verified ones the larger one', () => {
    const { g } = mk({ COST_IP_ANON_LLM_PER_HOUR: '2', COST_IP_LLM_PER_HOUR: '5' });
    const anon = () => g.precheck('plan', { req: req('3.3.3.3'), userId: null, verified: false });
    assert.ok(anon().ok); assert.ok(anon().ok); assert.equal(anon().ok, false);
    for (let i = 0; i < 5; i++) assert.ok(g.precheck('plan', { req: req('3.3.3.3'), userId: `v${i}`, verified: true }).ok);
    assert.equal(g.precheck('plan', { req: req('3.3.3.3'), userId: 'v9', verified: true }).ok, false);
});

test('report mode counts what enforce would refuse and refuses nothing', () => {
    const { g } = mk({ COST_GUARD_MODE: 'report', COST_IP_BUILDS_PER_HOUR: '1' });
    for (let i = 0; i < 4; i++) assert.ok(g.precheck('generate', { req: req('4.4.4.4'), userId: `u${i}` }).ok);
    assert.equal(g.stats.snapshot().totals.would_ip_limit, 3);
});

test('off mode: nothing counted or limited', () => {
    const { g } = mk({ COST_GUARD_MODE: 'off', COST_IP_BUILDS_PER_HOUR: '1' });
    for (let i = 0; i < 4; i++) assert.ok(g.precheck('generate', { req: req('4.4.4.4'), userId: 'u' }).ok);
});

test('budget: bookings stop exactly at the ceiling; the refusal is a 429 with a plain sentence', async () => {
    const { g } = mk({ VIBEBUILD_BUDGET_MODE: 'enforce', VIBEBUILD_DAILY_BUDGET_USD: '0.15' }); // 3 builds at 0.05
    const r = [];
    for (let i = 0; i < 5; i++) r.push(await g.book('generate'));
    assert.deepEqual(r.map((x) => x.ok), [true, true, true, false, false]);
    assert.equal(r[3].status, 429); assert.equal(r[3].body.code, 'daily_capacity'); assert.match(r[3].body.error, /^[\x20-\x7e]+$/);
});

test('budget: concurrent bookings never pass the ceiling', async () => {
    const { g, store } = mk({ VIBEBUILD_BUDGET_MODE: 'enforce', VIBEBUILD_DAILY_BUDGET_USD: '1' }); // 20 builds
    const results = await Promise.all(Array.from({ length: 100 }, () => g.book('generate')));
    assert.equal(results.filter((x) => x.ok).length, 20);
    const day = new Date(Date.UTC(2026, 10, 28, 12)).toISOString().slice(0, 10);
    assert.equal((await store.get(day)).booked, toMicro(1));
});

test('budget: release() gives a booking back exactly once', async () => {
    const { g } = mk({ VIBEBUILD_BUDGET_MODE: 'enforce', VIBEBUILD_DAILY_BUDGET_USD: '0.05' });
    const a = await g.book('generate');
    assert.ok(a.ok); assert.equal((await g.book('generate')).ok, false);
    await a.release(); await a.release();
    assert.ok((await g.book('generate')).ok);
    assert.equal((await g.book('generate')).ok, false);
});

test('budget: the day rolls over at UTC midnight', async () => {
    const { g, c } = mk({ VIBEBUILD_BUDGET_MODE: 'enforce', VIBEBUILD_DAILY_BUDGET_USD: '0.05' });
    assert.ok((await g.book('generate')).ok); assert.equal((await g.book('generate')).ok, false);
    c.advance(13 * 3_600_000);
    assert.ok((await g.book('generate')).ok);
});

test('budget fails CLOSED in enforce mode when the store is down, and open (with a log) in report mode', async () => {
    const store = new MemorySpendStore(); store.failing = true;
    const enforce = mk({ VIBEBUILD_BUDGET_MODE: 'enforce' }, { store });
    const r = await enforce.g.book('generate');
    assert.equal(r.ok, false); assert.equal(r.status, 503); assert.equal(r.body.code, 'budget_unavailable');
    assert.equal(enforce.reports[0].flow, 'capacity:vibebuild_budget_store');
    const report = mk({ VIBEBUILD_BUDGET_MODE: 'report' }, { store });
    assert.equal((await report.g.book('generate')).ok, true);
    assert.equal(report.g.stats.snapshot().totals.would_budget_unavailable, 1);
});

test('budget fails closed when no store is wired at all (there is no in-memory fallback outside tests)', async () => {
    const g = createCostGuard({ env: { VIBEBUILD_BUDGET_MODE: 'enforce' }, log: () => {}, report: () => {} });
    const r = await g.book('generate');
    assert.equal(r.ok, false); assert.equal(r.body.code, 'budget_unavailable');
});

test('budget in report mode books and counts but never refuses, even past the ceiling', async () => {
    const { g } = mk({ VIBEBUILD_BUDGET_MODE: 'report', VIBEBUILD_DAILY_BUDGET_USD: '0.05' });
    assert.ok((await g.book('generate')).ok); assert.ok((await g.book('generate')).ok);
    assert.equal(g.stats.snapshot().totals.would_daily_capacity, 1);
});

test('budget off: nothing booked; kinds without a price (apk, save, fork) are never booked', async () => {
    const off = mk({ VIBEBUILD_BUDGET_MODE: 'off' });
    assert.ok((await off.g.book('generate')).ok);
    const { g, store } = mk({ VIBEBUILD_BUDGET_MODE: 'enforce', VIBEBUILD_DAILY_BUDGET_USD: '0' });
    for (const k of ['apk', 'save', 'fork']) assert.ok((await g.book(k)).ok);
    assert.equal((await store.get('2026-11-28')).booked, 0);
});

test('operator pause (database flag) refuses with 503 in enforce mode', async () => {
    const store = new MemorySpendStore(); store.paused = true;
    const { g } = mk({ VIBEBUILD_BUDGET_MODE: 'enforce' }, { store });
    const r = await g.book('plan');
    assert.equal(r.ok, false); assert.equal(r.status, 503); assert.equal(r.body.code, 'paused');
});

test('alerts: one at 80% and one at the ceiling, once per day however many calls', async () => {
    const { g, reports } = mk({ VIBEBUILD_BUDGET_MODE: 'enforce', VIBEBUILD_DAILY_BUDGET_USD: '0.25' }); // 5 builds
    for (let i = 0; i < 8; i++) await g.book('generate');
    assert.deepEqual(reports.map((r) => r.flow), ['capacity:vibebuild_budget_80pct', 'capacity:vibebuild_budget_ceiling']);
    assert.ok(!JSON.stringify(reports).match(/user|token|prompt/i));
});

test('the database store maps the RPC answers and throws on errors and malformed answers', async () => {
    const calls = [];
    const mkClient = (answer) => ({ rpc: async (fn, args) => { calls.push([fn, args]); return answer(fn); } });
    const ok = createSupabaseSpendStore(mkClient(() => ({ data: { ok: true, booked: '50000' }, error: null })));
    assert.deepEqual(await ok.book('2026-11-28', 50000, 1e7, 'generate'), { ok: true, booked: 50000 });
    assert.deepEqual(calls[0], ['vibebuild_spend_book', { p_day: '2026-11-28', p_micro: 50000, p_cap_micro: 1e7, p_kind: 'generate' }]);
    const cap = createSupabaseSpendStore(mkClient(() => ({ data: { ok: false, reason: 'global_cap', booked: 1e7 }, error: null })));
    assert.equal((await cap.book('d', 1, 1, 'generate')).reason, 'global_cap');
    await assert.rejects(createSupabaseSpendStore(mkClient(() => ({ data: null, error: { code: '42883' } }))).book('d', 1, 1, 'generate'), /failed: 42883/);
    await assert.rejects(createSupabaseSpendStore(mkClient(() => ({ data: { ok: 'maybe' }, error: null }))).book('d', 1, 1, 'generate'), /malformed/);
    await assert.rejects(createSupabaseSpendStore(mkClient(() => ({ data: { ok: false, reason: 'weird', booked: 1 }, error: null }))).book('d', 1, 1, 'generate'), /malformed/);
});

test('stats never hold ids, tokens or addresses', () => {
    const { g } = mk({ COST_IP_BUILDS_PER_HOUR: '1' });
    g.precheck('generate', { req: req('66.66.66.66'), userId: 'secret-user-id' });
    g.precheck('generate', { req: req('66.66.66.66'), userId: 'secret-user-id' });
    const snap = JSON.stringify(g.stats.snapshot());
    assert.doesNotMatch(snap, /66\.66|secret-user/);
});
