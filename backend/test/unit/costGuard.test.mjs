import '../helpers/env.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
const { costConfig, killSwitchOn, createCostGuard, createCostStats, MemorySpendStore, createSupabaseSpendStore, isEstablished, _setWarnLog, HARD_CEILING_USD, PRICE_FLOOR_USD, toMicro } = await import('../../lib/costGuard.js');

const clock = (t = Date.UTC(2026, 10, 28, 12)) => ({ now: () => t, advance: (ms) => { t += ms; } });
const mk = (env = {}, extra = {}) => {
    const c = clock();
    const reports = [];
    const store = extra.store ?? new MemorySpendStore();
    const g = createCostGuard({ env: { COST_GUARD_MODE: 'enforce', COST_ESTABLISHED_RESERVE: '0', ...env }, store, now: c.now, report: (flow, e, ctx) => reports.push({ flow, msg: e.message, ctx }), log: () => {}, stats: createCostStats({ now: c.now, log: () => {} }) });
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
    assert.equal(PRICE_FLOOR_USD.generate, 0.10); assert.equal(PRICE_FLOOR_USD.tweak, 0.05);
    assert.equal(costConfig({ VIBEBUILD_PRICE_GENERATE_USD: 'x' }).prices.generate, toMicro(PRICE_FLOOR_USD.generate));
});

test('config: BOTH modes default to report (nothing refuses until switched on), and a typo never switches protection off', () => {
    assert.equal(costConfig({}).mode, 'report');
    assert.equal(costConfig({}).budgetMode, 'report');
    assert.equal(costConfig({ COST_GUARD_MODE: 'off' }).mode, 'off');
    assert.equal(costConfig({ COST_GUARD_MODE: 'Report' }).mode, 'report');
    assert.equal(costConfig({ COST_GUARD_MODE: 'enforce' }).mode, 'enforce');
    assert.equal(costConfig({ COST_GUARD_MODE: 'enforced' }).mode, 'enforce');
    assert.equal(costConfig({ VIBEBUILD_BUDGET_MODE: 'enforced' }).budgetMode, 'enforce');
});

test('config: 0/false/no read as OFF (what a person in an incident means), with a warning; other garbage is enforce, with a warning', () => {
    const lines = []; _setWarnLog((m) => lines.push(m));
    for (const v of ['0', 'false', 'no']) { assert.equal(costConfig({ VIBEBUILD_BUDGET_MODE: v }).budgetMode, 'off'); assert.equal(costConfig({ COST_GUARD_MODE: v }).mode, 'off'); }
    assert.equal(costConfig({ VIBEBUILD_BUDGET_MODE: 'maybe' }).budgetMode, 'enforce');
    assert.ok(lines.some((l) => /read as off/.test(l))); assert.ok(lines.some((l) => /unrecognised/.test(l)));
    _setWarnLog((m) => m);
});

test('kill switch: an unrecognised value stops AND logs a warning (no silent surprise)', () => {
    const lines = []; _setWarnLog((m) => lines.push(m));
    assert.equal(killSwitchOn('maybe'), true);
    assert.ok(lines.some((l) => /unrecognised value/.test(l)));
    const n = lines.length; killSwitchOn('on'); killSwitchOn('1');
    assert.equal(lines.length, n); // the plain on-words do not warn
    _setWarnLog((m) => m);
});

test('config: numeric limits are clamped into their range', () => {
    const c = costConfig({ COST_IP_BUILDS_PER_HOUR: '0', COST_IP_DAILY_SHARE: '9', COST_USER_GENERATE_PER_HOUR: 'abc', COST_IP_LLM_PER_HOUR: '7.9' });
    assert.equal(c.ip.buildHourly, 1); assert.equal(c.ipDailyMicro, toMicro(5)); /* share clamped to 50% of the ceiling */ assert.equal(c.userHourly.generate, 30); assert.equal(c.ip.llmHourly, 7);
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

test('per-IP daily SPEND share (a fraction of the ceiling, in booked dollars), reset at the UTC day boundary', () => {
    const { g, c } = mk({ COST_IP_DAILY_SHARE: '0.02', COST_IP_BUILDS_PER_HOUR: '100' }); // 2% of 10 USD = 0.20 USD = 4 tweaks at 0.05
    const hit = () => g.precheck('tweak', { req: req('7.7.7.7'), userId: null });
    for (let i = 0; i < 4; i++) assert.ok(hit().ok);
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
    assert.ok(anon().ok); assert.ok(anon().ok); assert.equal(anon().ok, false);   // the refused third gave its address slot back
    for (let i = 0; i < 3; i++) assert.ok(g.precheck('plan', { req: req('3.3.3.3'), userId: `v${i}`, verified: true }).ok);
    assert.equal(g.precheck('plan', { req: req('3.3.3.3'), userId: 'v9', verified: true }).ok, false); // 2 + 3 = the address's 5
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
    const { g } = mk({ VIBEBUILD_BUDGET_MODE: 'enforce', VIBEBUILD_DAILY_BUDGET_USD: '0.30' }); // 3 builds at 0.10
    const r = [];
    for (let i = 0; i < 5; i++) r.push(await g.book('generate'));
    assert.deepEqual(r.map((x) => x.ok), [true, true, true, false, false]);
    assert.equal(r[3].status, 429); assert.equal(r[3].body.code, 'daily_capacity'); assert.match(r[3].body.error, /^[\x20-\x7e]+$/);
});

test('budget: concurrent bookings never pass the ceiling', async () => {
    const { g, store } = mk({ VIBEBUILD_BUDGET_MODE: 'enforce', VIBEBUILD_DAILY_BUDGET_USD: '2' }); // 20 builds
    const results = await Promise.all(Array.from({ length: 100 }, () => g.book('generate')));
    assert.equal(results.filter((x) => x.ok).length, 20);
    const day = new Date(Date.UTC(2026, 10, 28, 12)).toISOString().slice(0, 10);
    assert.equal((await store.get(day)).booked, toMicro(2));
});

test('budget: release() gives a booking back exactly once', async () => {
    const { g } = mk({ VIBEBUILD_BUDGET_MODE: 'enforce', VIBEBUILD_DAILY_BUDGET_USD: '0.10' });
    const a = await g.book('generate');
    assert.ok(a.ok); assert.equal((await g.book('generate')).ok, false);
    await a.release(); await a.release();
    assert.ok((await g.book('generate')).ok);
    assert.equal((await g.book('generate')).ok, false);
});

test('budget: the day rolls over at UTC midnight', async () => {
    const { g, c } = mk({ VIBEBUILD_BUDGET_MODE: 'enforce', VIBEBUILD_DAILY_BUDGET_USD: '0.10' });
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
    const { g } = mk({ VIBEBUILD_BUDGET_MODE: 'report', VIBEBUILD_DAILY_BUDGET_USD: '0.10' });
    assert.ok((await g.book('generate')).ok); assert.ok((await g.book('generate')).ok);
    assert.equal(g.stats.snapshot().totals.would_daily_capacity, 1);
});

test('budget off: nothing booked; kinds without a price (apk, save, fork) cost nothing but still obey the pause and a dead store', async () => {
    const off = mk({ VIBEBUILD_BUDGET_MODE: 'off' });
    assert.ok((await off.g.book('generate')).ok);
    const { g, store } = mk({ VIBEBUILD_BUDGET_MODE: 'enforce', VIBEBUILD_DAILY_BUDGET_USD: '0' });
    for (const k of ['apk', 'save', 'fork']) assert.ok((await g.book(k)).ok);
    assert.equal((await store.get('2026-11-28')).booked, 0);
    store.paused = true;
    for (const k of ['apk', 'save', 'fork']) { const r = await g.book(k); assert.equal(r.ok, false); assert.equal(r.status, 503); assert.equal(r.body.code, 'paused'); }
    store.paused = false; store.failing = true;
    assert.equal((await g.book('save')).body.code, 'budget_unavailable');
});

test('operator pause (database flag) refuses with 503 in enforce mode', async () => {
    const store = new MemorySpendStore(); store.paused = true;
    const { g } = mk({ VIBEBUILD_BUDGET_MODE: 'enforce' }, { store });
    const r = await g.book('plan');
    assert.equal(r.ok, false); assert.equal(r.status, 503); assert.equal(r.body.code, 'paused');
});

test('alerts: one at 80% and one at the ceiling, once per day however many calls', async () => {
    const { g, reports } = mk({ VIBEBUILD_BUDGET_MODE: 'enforce', VIBEBUILD_DAILY_BUDGET_USD: '0.50' }); // 5 builds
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

// ---------- partitioning: one address or one identity factory cannot burn the day for everybody ----------

test('LOCKOUT: unestablished accounts and bots can book only up to 65% of the ceiling; established accounts keep the rest', async () => {
    const { g } = mk({ VIBEBUILD_BUDGET_MODE: 'enforce', VIBEBUILD_DAILY_BUDGET_USD: '10', COST_ESTABLISHED_RESERVE: '0.35' }); // 100 builds at 0.10
    let fresh = 0;
    for (let i = 0; i < 100; i++) if ((await g.book('generate', { established: false })).ok) fresh += 1;
    assert.equal(fresh, 65);                                   // the factory of throwaway accounts stops here
    const real = [];
    for (let i = 0; i < 40; i++) real.push((await g.book('generate', { established: true })).ok);
    assert.equal(real.filter(Boolean).length, 35);             // the reserved share is still there for real accounts
    assert.equal((await g.book('generate', { established: true })).ok, false); // and the ceiling still holds overall
});

test('LOCKOUT: our own bot books like an unestablished caller (it cannot take the reserved share either)', async () => {
    const { g } = mk({ VIBEBUILD_BUDGET_MODE: 'enforce', VIBEBUILD_DAILY_BUDGET_USD: '10', COST_ESTABLISHED_RESERVE: '0.35' });
    let ok = 0;
    for (let i = 0; i < 100; i++) if ((await g.book('generate', { established: true, internal: true })).ok) ok += 1;
    assert.equal(ok, 65);
});

test('LOCKOUT: one address (seven accounts, however many) cannot book more than its share of the ceiling in a day', () => {
    const { g } = mk({ COST_IP_BUILDS_PER_HOUR: '1000' }); // default share 15% of 10 USD = 1.50 USD = 15 builds
    let ok = 0;
    for (let i = 0; i < 100; i++) if (g.precheck('generate', { req: req('198.51.100.20'), userId: `acct-${i % 7}` }).ok) ok += 1;
    assert.equal(ok, 15);
    assert.ok(g.precheck('generate', { req: req('198.51.100.21'), userId: 'someone-else' }).ok); // everyone else is untouched
});

test('established: age, not anonymous; the email being "confirmed" proves nothing', () => {
    const now = Date.UTC(2026, 10, 28);
    const day = 86_400_000;
    assert.equal(isEstablished({ id: 'a', created_at: new Date(now - 4 * day).toISOString() }, {}, now), true);
    assert.equal(isEstablished({ id: 'a', created_at: new Date(now - 1 * day).toISOString() }, {}, now), false);
    assert.equal(isEstablished({ id: 'a', created_at: new Date(now - 30 * day).toISOString(), is_anonymous: true }, {}, now), false);
    assert.equal(isEstablished({ id: 'a', created_at: new Date(now - 30 * day).toISOString(), app_metadata: { provider: 'anonymous' } }, {}, now), false);
    assert.equal(isEstablished({ id: 'a' }, {}, now), false);
    assert.equal(isEstablished(null, {}, now), false);
    assert.equal(isEstablished({ id: 'a', created_at: new Date(now - 2 * day).toISOString() }, { COST_ESTABLISHED_DAYS: '1' }, now), true);
});

test('retry has its own per-person daily cap, and give-back returns it', () => {
    const { g } = mk({ COST_USER_RETRY_PER_DAY: '3', COST_USER_RETRY_PER_HOUR: '500', COST_IP_BUILDS_PER_HOUR: '1000', COST_IP_DAILY_SHARE: '0.5' });
    const hold = [];
    for (let i = 0; i < 3; i++) { const r = g.precheck('retry', { req: req(`10.0.0.${i}`), userId: 'u1' }); assert.ok(r.ok); hold.push(r); }
    const refused = g.precheck('retry', { req: req('10.0.0.9'), userId: 'u1' });
    assert.equal(refused.ok, false); assert.equal(refused.body.code, 'user_daily');
    hold[0].release();
    assert.ok(g.precheck('retry', { req: req('10.0.0.8'), userId: 'u1' }).ok);
});

test('the address phase runs before and apart from the person phase (junk bearers cost nothing past the address window)', () => {
    const { g } = mk({ COST_IP_BUILDS_PER_HOUR: '3' });
    let passed = 0;
    for (let i = 0; i < 30; i++) if (g.precheckIp('generate', { req: req('192.0.2.77') }).ok) passed += 1;
    assert.equal(passed, 3);
});

test('decisions reach the sink with the route, the decision and the mode (enforce refusals and report would-blocks)', () => {
    const seen = [];
    const c = clock();
    const g = createCostGuard({ env: { COST_GUARD_MODE: 'report', COST_IP_BUILDS_PER_HOUR: '1' }, store: new MemorySpendStore(), now: c.now, log: () => {}, report: () => {}, onDecision: (d) => seen.push([d.kind, d.decision, d.mode]) });
    g.precheck('generate', { req: req('1.1.1.1'), userId: 'u' }); g.precheck('generate', { req: req('1.1.1.1'), userId: 'u' });
    assert.deepEqual(seen, [['generate', 'ip_limit', 'report']]);
});

test('in report mode the guard logs the hashed address it chose next to fly-client-ip and req.ip, at most once a minute, never the address', () => {
    const lines = []; const c = clock();
    const g = createCostGuard({ env: { COST_GUARD_MODE: 'report', FLY_APP_NAME: 'x' }, store: new MemorySpendStore(), now: c.now, log: (l) => lines.push(l), report: () => {} });
    const r = { ip: '172.16.9.9', headers: { 'fly-client-ip': '198.51.100.7', 'x-forwarded-for': '198.51.100.7, 172.16.9.9' } };
    g.precheckIp('generate', { req: r }); g.precheckIp('generate', { req: r });
    assert.equal(lines.filter((l) => /ip-check/.test(l)).length, 1);
    const l = lines.find((x) => /ip-check/.test(x));
    assert.match(l, /chosen=[0-9a-f]{8} fly_client_ip=[0-9a-f]{8} req_ip=[0-9a-f]{8} xff_hops=2 fly_app=yes/);
    assert.doesNotMatch(l, /198\.51|172\.16/);
    c.advance(61_000); g.precheckIp('generate', { req: r });
    assert.equal(lines.filter((x) => /ip-check/.test(x)).length, 2);
});

test('BASELINE: a token-less caller on plan is limited per address in EVERY mode (report and off included), as the route always was', () => {
    for (const mode of ['report', 'off', 'enforce']) {
        const { g } = mk({ COST_GUARD_MODE: mode, COST_IP_ANON_LLM_PER_HOUR: '3' });
        let ok = 0;
        for (let i = 0; i < 30; i++) if (g.precheck('plan', { req: req(`77.0.0.1`), userId: null, verified: false }).ok) ok += 1;
        assert.equal(ok, 3, mode);
        assert.ok(g.precheck('plan', { req: req('77.0.0.2'), userId: null, verified: false }).ok, mode); // another address is untouched
    }
});

test('BASELINE default is 20 an hour per address for token-less callers (what the route allowed before)', () => {
    const g = createCostGuard({ env: {}, store: new MemorySpendStore(), log: () => {}, report: () => {} });
    let ok = 0;
    for (let i = 0; i < 100; i++) if (g.precheck('plan', { req: req('88.0.0.1'), userId: null, verified: false }).ok) ok += 1;
    assert.equal(ok, 20);
});
