import '../helpers/env.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
const { costConfig, killSwitchOn, createCostGuard, createCostStats, MemorySpendStore, createSupabaseSpendStore, isEstablished, _setWarnLog, HARD_CEILING_USD, PRICE_FLOOR_USD, toMicro } = await import('../../lib/costGuard.js');

const clock = (t = Date.UTC(2026, 10, 28, 12)) => ({ now: () => t, advance: (ms) => { t += ms; } });
// Round prices, so the limits below are easy to count; the real defaults have their own tests.
const ROUND_PRICES = { VIBEBUILD_PRICE_GENERATE_USD: '0.10', VIBEBUILD_PRICE_RETRY_USD: '0.10', VIBEBUILD_PRICE_TWEAK_USD: '0.05' };
const mk = (env = {}, extra = {}) => {
    const c = clock();
    const reports = [];
    const store = extra.store ?? new MemorySpendStore();
    const g = createCostGuard({ env: { COST_GUARD_MODE: 'enforce', COST_ESTABLISHED_RESERVE: '0', ...ROUND_PRICES, ...env }, store, now: c.now, report: (flow, e, ctx) => reports.push({ flow, msg: e.message, ctx }), log: () => {}, stats: createCostStats({ now: c.now, log: () => {} }) });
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

test('booked prices: the measured averages (0.010 a build, 0.011 a change) plus about 10%, not the old 0.03', () => {
    assert.deepEqual([PRICE_FLOOR_USD.generate, PRICE_FLOOR_USD.retry, PRICE_FLOOR_USD.tweak], [0.011, 0.011, 0.012]);
    const { prices } = costConfig({});
    assert.deepEqual([prices.generate, prices.retry, prices.tweak], [11000, 11000, 12000]);
});

test('budget: the default mode ENFORCES (answer 87); VIBEBUILD_BUDGET_MODE=report is the one-value rollback that refuses nothing', async () => {
    assert.equal(costConfig({}).budgetMode, 'enforce');
    const enforced = createCostGuard({ env: { VIBEBUILD_DAILY_BUDGET_USD: '0.03' }, store: new MemorySpendStore(), log: () => {}, report: () => {} });
    assert.deepEqual(await Promise.all(['generate', 'generate', 'generate'].map(async (k) => (await enforced.book(k, { established: true })).ok)).then((x) => x), [true, true, false]);
    const rolledBack = createCostGuard({ env: { VIBEBUILD_DAILY_BUDGET_USD: '0.03', VIBEBUILD_BUDGET_MODE: 'report' }, store: new MemorySpendStore(), log: () => {}, report: () => {} });
    for (const kind of ['generate', 'tweak', 'generate', 'retry']) assert.equal((await rolledBack.book(kind, { established: true })).ok, true);
});

test('config: the address windows default to report, the budget to enforce, and a typo never switches protection off', () => {
    assert.equal(costConfig({}).mode, 'report');
    assert.equal(costConfig({}).budgetMode, 'enforce');
    assert.equal(costConfig({ COST_GUARD_MODE: 'off' }).mode, 'off');
    assert.equal(costConfig({ COST_GUARD_MODE: 'Report' }).mode, 'report');
    assert.equal(costConfig({ COST_GUARD_MODE: 'enforce' }).mode, 'enforce');
    assert.equal(costConfig({ COST_GUARD_MODE: 'enforced' }).mode, 'enforce');
    assert.equal(costConfig({ VIBEBUILD_BUDGET_MODE: 'enforced' }).budgetMode, 'enforce');
});

test('config: 0/false/no read as OFF (what a person in a hurry means), with a warning; other garbage is enforce, with a warning', () => {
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

test('budget FAILS CLOSED when the store is down (D5): enforce refuses new AI work with 503 budget_unavailable, logged, one alert per 10 minutes', async () => {
    const store = new MemorySpendStore(); store.failing = true;
    const lines = []; const reports = []; const c = clock();
    const g = createCostGuard({ env: { VIBEBUILD_BUDGET_MODE: 'enforce' }, store, now: c.now, log: (l) => lines.push(l), report: (flow, e) => reports.push({ flow, msg: e.message }) });
    for (const kind of ['generate', 'tweak', 'plan', 'retry', 'generate']) {
        const r = await g.book(kind);
        assert.equal(r.ok, false); assert.equal(r.status, 503); assert.equal(r.body.code, 'budget_unavailable'); assert.match(r.body.error, /temporarily unavailable/i);
    }
    assert.ok(lines.some((l) => /fail closed/.test(l)));
    assert.deepEqual(reports.map((r) => r.flow), ['capacity:vibebuild_budget_store_closed']);
    assert.match(reports[0].msg, /REFUSED/);
    c.advance(11 * 60_000);
    await g.book('generate');
    assert.equal(reports.length, 2);
    assert.equal(g.stats.snapshot().totals.budget_unavailable, 6);
    assert.equal(g.stats.snapshot().totals.allowed_fail_open, undefined);
    store.failing = false;
    assert.equal((await g.book('generate')).ok, true);   // recovers by itself once the store answers again
});

test('budget store down: report mode and the VIBEBUILD_BUDGET_FAIL_OPEN rollback still ALLOW (logged, alerted)', async () => {
    const store = new MemorySpendStore(); store.failing = true;
    for (const env of [{ VIBEBUILD_BUDGET_MODE: 'report' }, { VIBEBUILD_BUDGET_MODE: 'enforce', VIBEBUILD_BUDGET_FAIL_OPEN: 'true' }]) {
        const lines = []; const reports = []; const c = clock();
        const g = createCostGuard({ env, store, now: c.now, log: (l) => lines.push(l), report: (flow, e) => reports.push({ flow, msg: e.message }) });
        for (let i = 0; i < 3; i++) assert.equal((await g.book('generate')).ok, true);
        assert.ok(lines.some((l) => /fail open/.test(l)));
        assert.deepEqual(reports.map((r) => r.flow), ['capacity:vibebuild_budget_store']);
        assert.match(reports[0].msg, /ALLOWED/);
        assert.equal(g.stats.snapshot().totals.allowed_fail_open, 3);
    }
    assert.equal(costConfig({}).failOpen, false);
    for (const v of ['1', 'on', 'TRUE', ' yes ']) assert.equal(costConfig({ VIBEBUILD_BUDGET_FAIL_OPEN: v }).failOpen, true);
    for (const v of ['0', 'false', 'nope', '']) assert.equal(costConfig({ VIBEBUILD_BUDGET_FAIL_OPEN: v }).failOpen, false);
});

test('budget fails closed when no store is wired at all (still no in-memory fallback outside tests)', async () => {
    const reports = [];
    const g = createCostGuard({ env: { VIBEBUILD_BUDGET_MODE: 'enforce' }, log: () => {}, report: (flow) => reports.push(flow) });
    const r = await g.book('generate');
    assert.equal(r.ok, false); assert.equal(r.body.code, 'budget_unavailable');
    assert.deepEqual(reports, ['capacity:vibebuild_budget_store_closed']);
});

test('budget in report mode books and counts but never refuses, even past the ceiling', async () => {
    const { g } = mk({ VIBEBUILD_BUDGET_MODE: 'report', VIBEBUILD_DAILY_BUDGET_USD: '0.10' });
    assert.ok((await g.book('generate')).ok); assert.ok((await g.book('generate')).ok);
    assert.equal(g.stats.snapshot().totals.would_daily_capacity, 1);
});

test('budget off: nothing booked; kinds without a price (apk, save, fork) cost nothing and obey the pause; a dead store refuses only priced AI work', async () => {
    const off = mk({ VIBEBUILD_BUDGET_MODE: 'off' });
    assert.ok((await off.g.book('generate')).ok);
    const { g, store } = mk({ VIBEBUILD_BUDGET_MODE: 'enforce', VIBEBUILD_DAILY_BUDGET_USD: '0' });
    for (const k of ['apk', 'save', 'fork']) assert.ok((await g.book(k)).ok);
    assert.equal((await store.get('2026-11-28')).booked, 0);
    store.paused = true;
    for (const k of ['apk', 'save', 'fork']) { const r = await g.book(k); assert.equal(r.ok, false); assert.equal(r.status, 503); assert.equal(r.body.code, 'paused'); }
    store.paused = false; store.failing = true;
    for (const k of ['apk', 'save', 'fork']) assert.equal((await g.book(k)).ok, true); // no AI money: a dead store does not stop them (D5 closes priced kinds only)
    assert.equal((await g.book('generate')).ok, false);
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
    assert.deepEqual(calls[0], ['vibebuild_spend_book', { p_day: '2026-11-28', p_micro: 50000, p_cap_micro: 1e7, p_kind: 'generate', p_pool: null, p_pool_cap_micro: null }]);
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

test('POOLS: established accounts cannot consume the whole ceiling (new users keep their own minimum), and new accounts cannot take the established reserve', async () => {
    const { g } = mk({ VIBEBUILD_BUDGET_MODE: 'enforce', VIBEBUILD_DAILY_BUDGET_USD: '10', COST_ESTABLISHED_RESERVE: '0.35', COST_NEW_RESERVE: '0.20' }); // 100 builds at 0.10
    let est = 0;
    for (let i = 0; i < 120; i++) if ((await g.book('generate', { established: true })).ok) est += 1;
    assert.equal(est, 80);                                       // established accounts alone stop at 80%: the last 20% is for new users
    let fresh = 0;
    for (let i = 0; i < 60; i++) if ((await g.book('generate', { established: false })).ok) fresh += 1;
    assert.equal(fresh, 20);                                     // so a brand-new user still builds after a busy day of established users
    assert.equal((await g.book('generate', { established: false })).ok, false);
    const g2 = mk({ VIBEBUILD_BUDGET_MODE: 'enforce', VIBEBUILD_DAILY_BUDGET_USD: '10', COST_ESTABLISHED_RESERVE: '0.35', COST_NEW_RESERVE: '0.20' }).g;
    let nu = 0;
    for (let i = 0; i < 120; i++) if ((await g2.book('generate', { established: false })).ok) nu += 1;
    assert.equal(nu, 65);                                        // a factory of fresh accounts stops at 65%: 35% stays for established accounts
    let e2 = 0;
    for (let i = 0; i < 60; i++) if ((await g2.book('generate', { established: true })).ok) e2 += 1;
    assert.equal(e2, 35);
});

test('POOLS: the bot (Telegram) has a pool of its own: it cannot use up the new-account share, and new accounts cannot use up the bot share', async () => {
    const env = { VIBEBUILD_BUDGET_MODE: 'enforce', VIBEBUILD_DAILY_BUDGET_USD: '10', COST_BOT_SHARE: '0.15', COST_ESTABLISHED_RESERVE: '0.35' };
    const { g } = mk(env);
    let bot = 0;
    for (let i = 0; i < 100; i++) if ((await g.book('generate', { established: true, internal: true })).ok) bot += 1;
    assert.equal(bot, 15);                                       // 15% of the ceiling, however many chats there are
    let fresh = 0;
    for (let i = 0; i < 100; i++) if ((await g.book('generate', { established: false })).ok) fresh += 1;
    assert.equal(fresh, 65 - 0);                                 // new accounts still have their full pool (65%): the bot did not eat it
    const h = mk(env).g;
    for (let i = 0; i < 65; i++) await h.book('generate', { established: false });
    assert.equal((await h.book('generate', { established: true, internal: true })).ok, true);   // and a full new-account pool does not block the bot
});

test('POOLS: a pool refusal is a plain 429 daily_capacity, the ceiling alert fires only for the real ceiling, and a release returns the pool', async () => {
    const { g, reports } = mk({ VIBEBUILD_BUDGET_MODE: 'enforce', VIBEBUILD_DAILY_BUDGET_USD: '1', COST_BOT_SHARE: '0.1' });   // bot pool = 1 build
    const a = await g.book('generate', { internal: true });
    assert.ok(a.ok);
    const r = await g.book('generate', { internal: true });
    assert.equal(r.ok, false); assert.equal(r.status, 429); assert.equal(r.body.code, 'daily_capacity');
    assert.equal(reports.filter((x) => x.flow === 'capacity:vibebuild_budget_ceiling').length, 0);
    await a.release();
    assert.ok((await g.book('generate', { internal: true })).ok);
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
    const { g } = mk({ COST_IP_LOOKUP_PER_HOUR: '10' });
    let passed = 0;
    for (let i = 0; i < 30; i++) if (g.precheckIp('generate', { req: req('192.0.2.77') }).ok) passed += 1;
    assert.equal(passed, 10);                                   // at most 10 sign-in lookups can come from one address in an hour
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

// ---------- people on a shared network, and windows that nobody else can burn ----------

test('SHARED NETWORK: proved ESTABLISHED people are limited per person, not per address; unproved and brand-new accounts still count against the address', () => {
    const { g } = mk({ COST_IP_BUILDS_PER_HOUR: '3', COST_IP_LOOKUP_PER_HOUR: '1000' });
    let ok = 0;
    for (let i = 0; i < 20; i++) if (g.precheck('generate', { req: req('10.9.9.9'), userId: `est-${i}`, established: true }).ok) ok += 1;
    assert.equal(ok, 20);                                       // twenty people behind one address, all fine
    let fresh = 0;
    for (let i = 0; i < 20; i++) if (g.precheck('generate', { req: req('10.9.9.8'), userId: `new-${i}`, established: false }).ok) fresh += 1;
    assert.equal(fresh, 3);                                     // a batch of fresh accounts from one address is still capped
    let anon = 0;
    for (let i = 0; i < 20; i++) if (g.precheck('generate', { req: req('10.9.9.7'), userId: null }).ok) anon += 1;
    assert.equal(anon, 3);
    assert.equal(g.precheck('generate', { req: req('10.9.9.9'), userId: 'est-0', established: true }).ok, true);
});

test('SHARED NETWORK: an established person is still limited per person', () => {
    const { g } = mk({ COST_USER_GENERATE_PER_HOUR: '2', COST_IP_LOOKUP_PER_HOUR: '1000' });
    const r = () => g.precheck('generate', { req: req('10.8.8.8'), userId: 'est-1', established: true }).ok;
    assert.deepEqual([r(), r(), r()], [true, true, false]);
});

test('NOBODY ELSE CAN BURN A WINDOW: an unproved caller is keyed on the address, never on an id they typed; a proved person is untouched', () => {
    const { g } = mk({ COST_USER_SAVE_PER_HOUR: '5', COST_IP_LOOKUP_PER_HOUR: '1000', COST_IP_HEAVY_PER_HOUR: '1000' });
    for (let i = 0; i < 100; i++) g.precheck('save', { req: req('66.6.6.6'), userId: null });               // an attacker naming a victim: the id is not even passed in
    const victim = () => g.precheck('save', { req: req('55.5.5.5'), userId: 'victim-id', established: true }).ok;
    assert.deepEqual([victim(), victim(), victim(), victim(), victim(), victim()], [true, true, true, true, true, false]);   // the victim has their own 5, not 0
    const fresh = mk({ COST_USER_SAVE_PER_HOUR: '5', COST_IP_LOOKUP_PER_HOUR: '1000', COST_IP_HEAVY_PER_HOUR: '1000' }).g;
    for (let i = 0; i < 100; i++) fresh.precheck('save', { req: req('66.6.6.6'), userId: null });
    assert.equal(fresh.precheck('save', { req: req('55.5.5.5'), userId: 'victim-id', established: true }).ok, true);
});

test('RPC TIMEOUT: a budget call that never answers is a refusal in enforce (fail closed, D5) and an allow in report mode, within the timeout', async () => {
    const never = { rpc: () => new Promise(() => {}) };
    const store = createSupabaseSpendStore(never, { timeoutMs: 40 });
    const t0 = Date.now();
    await assert.rejects(store.book('2026-11-28', 1, 1, 'generate'), /timed out/);
    assert.ok(Date.now() - t0 < 1000);
    const c = clock();
    const enforce = createCostGuard({ env: { VIBEBUILD_BUDGET_MODE: 'enforce' }, store, now: c.now, log: () => {}, report: () => {} });
    const t1 = Date.now();
    const r = await enforce.book('generate');
    assert.equal(r.ok, false); assert.equal(r.status, 503); assert.equal(r.body.code, 'budget_unavailable'); assert.ok(Date.now() - t1 < 1000);
    const report = createCostGuard({ env: { VIBEBUILD_BUDGET_MODE: 'report' }, store, now: c.now, log: () => {}, report: () => {} });
    assert.equal((await report.book('generate')).ok, true);
    await assert.doesNotReject((async () => { const ok = new MemorySpendStore(); const g = createCostGuard({ env: { VIBEBUILD_BUDGET_MODE: 'enforce' }, store: ok, now: c.now, log: () => {}, report: () => {} }); const b = await g.book('generate'); await b.release(); })());
});

// ---------- round 4 ----------

test('LATE BOOKING: a booking the database commits after the 2.5 s timeout is released when the answer arrives (counted); one that cannot be released is counted as leaked', async () => {
    const calls = [];
    const slow = { rpc: (fn, args) => { calls.push(fn); return new Promise((resolve) => setTimeout(() => resolve({ data: fn === 'vibebuild_spend_book' ? { ok: true, booked: 100000 } : null, error: null }), fn === 'vibebuild_spend_book' ? 80 : 1)); } };
    const store = createSupabaseSpendStore(slow, { timeoutMs: 20 });
    await assert.rejects(store.book('2026-11-28', 100000, 1e7, 'generate', 'new', 6.5e6), /timed out/);
    await new Promise((r) => setTimeout(r, 300));
    assert.deepEqual(calls, ['vibebuild_spend_book', 'vibebuild_spend_release']);   // the late booking was given back
    assert.equal(store.late.released, 1); assert.equal(store.late.leaked, 0);
    const broken = { rpc: (fn) => new Promise((resolve) => setTimeout(() => resolve(fn === 'vibebuild_spend_book' ? { data: { ok: true, booked: 1 }, error: null } : { data: null, error: { code: 'XX000' } }), fn === 'vibebuild_spend_book' ? 60 : 1)) };
    const lines = [];
    const s2 = createSupabaseSpendStore(broken, { timeoutMs: 20, log: (m) => lines.push(m) });
    await assert.rejects(s2.book('2026-11-28', 100000, 1e7, 'generate'), /timed out/);
    await new Promise((r) => setTimeout(r, 300));
    assert.equal(s2.late.leaked, 1); assert.match(lines[0], /leaked 100000/);
});

test('TOKENLESS TALLY: report mode shows, per route and app version, how many calls arrive proved and how many with nothing', () => {
    const lines = []; const c = clock();
    const g = createCostGuard({ env: { COST_GUARD_MODE: 'report' }, store: new MemorySpendStore(), now: c.now, log: (l) => lines.push(l), report: () => {} });
    const r = (ip, v) => ({ ip, headers: v ? { 'x-app-version': v } : {} });
    g.precheck('generate', { req: r('1.1.1.1', '2.7.5'), userId: 'u1' });
    g.precheck('generate', { req: r('1.1.1.2', '2.7.5'), userId: null });
    g.precheck('generate', { req: r('1.1.1.3'), userId: null });
    return g.snapshot().then((s) => {
        const row = (v) => s.callers.find((x) => x.kind === 'generate' && x.version === v);
        assert.deepEqual([row('2.7.5').proved, row('2.7.5').tokenless, row('none').tokenless], [1, 1, 1]);
        const line = lines.find((l) => /callers kind=generate app_version=2.7.5/.test(l));
        assert.match(line, /proved=1 tokenless=0/);
        assert.doesNotMatch(lines.join('\n'), /1\.1\.1\./);
    });
});

test('the tokenless baseline is configurable on its own (COST_UNPROVED_<KIND>_PER_HOUR) and defaults to the per-person numbers', () => {
    const a = mk({ COST_UNPROVED_GENERATE_PER_HOUR: '2', COST_IP_LOOKUP_PER_HOUR: '1000', COST_IP_BUILDS_PER_HOUR: '1000' }).g;
    const hit = (g) => g.precheck('generate', { req: req('9.8.7.6'), userId: null }).ok;
    assert.deepEqual([hit(a), hit(a), hit(a)], [true, true, false]);
    const d = mk({ COST_IP_LOOKUP_PER_HOUR: '1000', COST_IP_BUILDS_PER_HOUR: '1000', COST_IP_DAILY_SHARE: '0.5' }).g;
    let n = 0; for (let i = 0; i < 100; i++) if (hit(d)) n += 1;
    assert.equal(n, 30);                                   // unchanged default
    assert.equal(costConfig({}).ip.lookupHourly, 300);      // S7: the lookup window default is unchanged and is COST_IP_LOOKUP_PER_HOUR
    assert.equal(costConfig({ COST_IP_LOOKUP_PER_HOUR: '1200' }).ip.lookupHourly, 1200);
});

test('S3: anonymous bot chats have a pool of their own (COST_BOT_ANON_SHARE), separate from linked Telegram users (COST_BOT_SHARE)', async () => {
    const { g } = mk({ VIBEBUILD_BUDGET_MODE: 'enforce', VIBEBUILD_DAILY_BUDGET_USD: '10', COST_BOT_ANON_SHARE: '0.05', COST_BOT_SHARE: '0.15' });
    let anon = 0; for (let i = 0; i < 40; i++) if ((await g.book('generate', { internal: true, anonymousBot: true })).ok) anon += 1;
    let linked = 0; for (let i = 0; i < 40; i++) if ((await g.book('generate', { internal: true })).ok) linked += 1;
    assert.deepEqual([anon, linked], [5, 15]);
});

test('S6: revert is a priced, identity route with its own windows', () => {
    const c = costConfig({});
    assert.equal(c.prices.revert, toMicro(0.01)); assert.equal(c.userHourly.revert, 20);
});

test('S5 RECOVERY: a booking whose build never produced anything is given back by the sweep after COST_HOLD_MINUTES; spent ones are kept; an explicit refund is not released twice', async () => {
    const store = new MemorySpendStore();
    const { g } = mk({ VIBEBUILD_BUDGET_MODE: 'enforce', VIBEBUILD_DAILY_BUDGET_USD: '10', COST_HOLD_MINUTES: '15' }, { store });
    const day = '2026-11-28';
    const make = async (id, project) => { const b = await g.book('generate'); await b.attach(id); store.projects.set(id, project); return b; };
    await make('hung', { status: 'building' });
    await make('ready', { status: 'ready' });
    await make('dispatch', { status: 'failed', error_reason: 'DISPATCH_ERROR: HTTP 504' });
    await make('worker-ran', { status: 'failed', error_reason: 'WORKER_ERROR: boom' });
    const refunded = await make('refunded', { status: 'building' });
    assert.equal((await store.get(day)).booked, toMicro(0.5));
    await refunded.release(); await refunded.release();                             // a refund releases once, however often it is called
    assert.equal((await store.get(day)).booked, toMicro(0.4));
    assert.deepEqual(await g.sweepHolds(), { released: 0, settled: 0 });             // nothing is older than 15 minutes yet
    for (const h of store.holds.values()) h.at -= 16 * 60_000;
    assert.deepEqual(await g.sweepHolds(), { released: 2, settled: 2 });             // the hung build and the dispatch failure come back; the ready one and the one that ran stay
    assert.equal((await store.get(day)).booked, toMicro(0.2));
    assert.deepEqual(await g.sweepHolds(), { released: 0, settled: 0 });             // and the sweep is idempotent
    assert.equal(store.holds.size, 0);
});

test('S5: the sweep never throws and does nothing when the budget is off or the store is down', async () => {
    const store = new MemorySpendStore(); store.failing = true;
    const lines = [];
    const down = createCostGuard({ env: { VIBEBUILD_BUDGET_MODE: 'enforce' }, store, log: (l) => lines.push(l), report: () => {} });
    assert.equal(await down.sweepHolds(), null); assert.match(lines.join(), /hold sweep skipped/);
    const off = createCostGuard({ env: { VIBEBUILD_BUDGET_MODE: 'off' }, store: new MemorySpendStore(), log: () => {}, report: () => {} });
    assert.equal(await off.sweepHolds(), null);
    assert.equal(costConfig({}).holdMinutes, 15);
});

test('changes: 150 a day per account by default (COST_USER_TWEAK_PER_DAY overrides); the refusal says it resets at midnight UTC', () => {
    assert.equal(costConfig({}).userDaily.tweak, 150);
    assert.equal(costConfig({ COST_USER_TWEAK_PER_DAY: '40' }).userDaily.tweak, 40);
    const { g } = mk({ COST_USER_TWEAK_PER_DAY: '3', COST_USER_TWEAK_PER_HOUR: '500', COST_IP_BUILDS_PER_HOUR: '1000', COST_IP_DAILY_SHARE: '0.5' });
    for (let i = 0; i < 3; i++) assert.ok(g.precheck('tweak', { req: req(`10.0.1.${i}`), userId: 'u2' }).ok);
    const refused = g.precheck('tweak', { req: req('10.0.1.9'), userId: 'u2' });
    assert.equal(refused.ok, false); assert.equal(refused.status, 429); assert.equal(refused.body.code, 'user_daily');
    assert.match(refused.body.error, /midnight UTC/);
    assert.doesNotMatch(refused.body.error, /pro|upgrade|subscri|pay/i);
    assert.match(refused.body.resets_at, /T00:00:00\.000Z$/);
    assert.ok(refused.retryAfter > 0 && refused.retryAfter <= 86_400);
    assert.ok(g.precheck('tweak', { req: req('10.0.1.10'), userId: 'u3' }).ok, 'another account is not affected');
});

// ---------- D4: monthly loss budget ----------

test('MONTH BUDGET (D4): $500 by default; one alert at 50% and one at 80% per month, from the month-to-date booked ledger', async () => {
    assert.equal(costConfig({}).monthlyBudgetUsd, 500);
    assert.equal(costConfig({ VIBEBUILD_MONTHLY_BUDGET_USD: '200' }).monthlyBudgetUsd, 200);
    assert.equal(costConfig({ VIBEBUILD_MONTHLY_BUDGET_USD: 'lots' }).monthlyBudgetUsd, 500);
    const store = new MemorySpendStore();
    const { g, c, reports } = mk({ VIBEBUILD_BUDGET_MODE: 'enforce' }, { store });   // clock: 2026-11-28
    const put = (day, usd) => { store._row(day).booked += toMicro(usd); };
    put('2026-10-31', 400);                                // last month: not counted
    put('2026-11-01', 100); put('2026-11-20', 140);        // $240 = 48%
    let r = await g.checkMonthBudget();
    assert.equal(r.month, '2026-11'); assert.equal(r.bookedUsd, 240); assert.deepEqual(r.levels, []); assert.equal(reports.length, 0);
    put('2026-11-28', 20);                                 // $260 = 52%
    r = await g.checkMonthBudget(); await g.checkMonthBudget();
    assert.deepEqual(reports.map((x) => x.flow), ['capacity:vibebuild_month_budget_50pct']);
    assert.match(reports[0].msg, /50% of the \$500 monthly loss budget/);
    assert.equal(reports[0].ctx.month_to_date_usd, '260.00');
    put('2026-11-28', 150);                                // $410 = 82%
    await g.checkMonthBudget(); await g.checkMonthBudget();
    assert.deepEqual(reports.map((x) => x.flow), ['capacity:vibebuild_month_budget_50pct', 'capacity:vibebuild_month_budget_80pct']);
    c.advance(4 * 86_400_000);                             // 2026-12-02: a new month starts from zero
    r = await g.checkMonthBudget();
    assert.equal(r.month, '2026-12'); assert.equal(r.bookedUsd, 0); assert.equal(reports.length, 2);
});

test('MONTH BUDGET: a dead store skips the check (logged, never throws); budget off skips it entirely', async () => {
    const store = new MemorySpendStore(); store.failing = true;
    const lines = [];
    const g = createCostGuard({ env: { VIBEBUILD_BUDGET_MODE: 'enforce' }, store, log: (l) => lines.push(l), report: () => {} });
    assert.equal(await g.checkMonthBudget(), null);
    assert.ok(lines.some((l) => /month budget check skipped/.test(l)));
    const off = createCostGuard({ env: { VIBEBUILD_BUDGET_MODE: 'off' }, store: new MemorySpendStore(), log: () => {}, report: () => {} });
    assert.equal(await off.checkMonthBudget(), null);
});

test('MONTH BUDGET: the Supabase store sums booked_micro over the month and times out like the other calls', async () => {
    const seen = [];
    const client = { from: (t) => { seen.push(t); const q = { select: () => q, gte: (_, v) => { seen.push(v); return q; }, lte: (_, v) => { seen.push(v); return Promise.resolve({ data: [{ booked_micro: 1_000_000 }, { booked_micro: '2500000' }], error: null }); } }; return q; } };
    assert.equal(await createSupabaseSpendStore(client).monthBooked('2026-12-01', '2026-12-18'), 3_500_000);
    assert.deepEqual(seen, ['vibebuild_spend_daily', '2026-12-01', '2026-12-18']);
    const never = { from: () => { const q = { select: () => q, gte: () => q, lte: () => new Promise(() => {}) }; return q; } };
    await assert.rejects(createSupabaseSpendStore(never, { timeoutMs: 30 }).monthBooked('2026-12-01', '2026-12-18'), /timed out/);
    const bad = { from: () => { const q = { select: () => q, gte: () => q, lte: () => Promise.resolve({ data: null, error: { code: '42P01' } }) }; return q; } };
    await assert.rejects(createSupabaseSpendStore(bad).monthBooked('2026-12-01', '2026-12-18'), /42P01/);
});
