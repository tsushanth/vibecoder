import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { createHandler } from '../../proxy-app/server.js';
import { createLimiter, memoryStore } from '../limits.js';
import { createMeter } from '../meter.js';
import { createMakerBudget, createPlatformAiAlerts, nextUtcMidnight } from '../makerBudget.js';
import { createMemoryOwnerStore, createMemoryWarningStore } from '../../store/owners.js';

const OR_KEY = 'test-openrouter-key';
const APPS = Object.fromEntries(['a1', 'a2', 'a3', 'b1', 'loose'].map((id) => [id, { enabled: true, manifest: { connectors: {} } }]));
const ask = { messages: [{ role: 'user', content: 'hi' }] };

// Each AI call costs `cost` dollars. Per-app cap, maker budgets and the backstop are in millionths of a dollar.
async function boot({ appCap = 50_000, budgets = { free: 250_000, pro: 1_250_000, team: 5_000_000 }, backstop = 10_000_000, cost = 0.02, enabled = true, alertPcts = [0.5, 0.8] } = {}) {
    let t = Date.UTC(2026, 11, 18, 23, 50, 0);
    const now = () => t;
    const store = memoryStore({ now });
    const limiter = createLimiter({ store, now, perIpPerMin: 1e6, perAppPerMin: 1e6, dailyCalls: 1e6, dailySpendMicros: appCap });
    const globalAi = createLimiter({ store, now, perIpPerMin: 1e9, perAppPerMin: 1e9, dailyCalls: 1e9, dailySpendMicros: backstop });
    const owners = createMemoryOwnerStore();
    const warnings = createMemoryWarningStore();
    const logs = []; const reports = []; const upstream = [];
    const makerBudget = createMakerBudget({ store, owners, budgets, warnAt: 0.8, enabled, now, log: (l) => logs.push(l), onWarn: (w) => warnings.add(w) });
    const platformAiAlerts = createPlatformAiAlerts({ store, cap: backstop, thresholds: alertPcts, now, log: (l) => logs.push(l), report: (flow, message, ctx) => reports.push({ flow, message, ctx }) });
    const handler = createHandler({
        appStore: { get: async (id) => APPS[id] || null }, secretStore: { get: async () => undefined },
        limiter, globalAiLimiter: globalAi, makerBudget, platformAiAlerts, meter: createMeter({ sink: async () => {}, now }),
        fetchImpl: async (url) => { upstream.push(String(url)); return new Response(JSON.stringify({ choices: [{ message: { content: 'ok' } }], usage: { prompt_tokens: 1, completion_tokens: 1, cost } }), { status: 200, headers: { 'content-type': 'application/json' } }); },
        resolve: async () => ['93.184.216.34'], openRouterKey: OR_KEY, log: () => {}, baseDomain: 'vibebuild.cc',
    });
    const server = http.createServer(handler);
    await new Promise((r) => server.listen(0, '127.0.0.1', r));
    const { port } = server.address();
    const ai = async (app) => { const r = await fetch(`http://127.0.0.1:${port}/${app}/ai`, { method: 'POST', headers: { 'content-type': 'application/json', 'fly-client-ip': '7.7.7.7' }, body: JSON.stringify(ask) }); return { status: r.status, body: await r.json(), retryAfter: r.headers.get('retry-after') }; };
    return { ai, owners, warnings, logs, reports, upstream, setNow: (ms) => { t = ms; }, now, close: () => new Promise((r) => server.close(r)) };
}

test('one maker using up their budget stops only their own apps, never another maker\'s', async () => {
    const s = await boot({ appCap: 100_000, budgets: { free: 100_000, pro: 500_000, team: 2_000_000 }, cost: 0.03 });
    try {
        await s.owners.set('a1', 'maker-a', 'free'); await s.owners.set('a2', 'maker-a', 'free'); await s.owners.set('b1', 'maker-b', 'free');
        // 30_000 per call: a1, a2, a1, a2 = 120_000 >= 100_000 (each app is still under its own 100_000 cap: 60_000)
        for (const app of ['a1', 'a2', 'a1', 'a2']) assert.equal((await s.ai(app)).status, 200, app);
        const before = s.upstream.length;
        for (const app of ['a1', 'a2']) {
            const r = await s.ai(app);
            assert.equal(r.status, 429, app);
            assert.deepEqual([r.body.error, r.body.reason, r.body.message], ['ai_limit_reached', 'maker_ai_cap', 'AI limit reached for today, resets at 00:00 UTC']);
            assert.equal(r.body.resetsAt, '2026-12-19T00:00:00.000Z');
            assert.ok(Number(r.retryAfter) > 0 && Number(r.retryAfter) <= 600);
        }
        assert.equal(s.upstream.length, before, 'a refused call never reaches the provider');
        assert.equal((await s.ai('b1')).status, 200, 'maker B is not affected');
        assert.equal((await s.ai('a3')).status, 200, 'an app with no known maker keeps only its own cap');
    } finally { await s.close(); }
});

test('the per-app cap still applies under a maker with budget left', async () => {
    const s = await boot({ appCap: 50_000, cost: 0.03 });
    try {
        await s.owners.set('a1', 'maker-a', 'pro'); await s.owners.set('a2', 'maker-a', 'pro');
        assert.equal((await s.ai('a1')).status, 200); assert.equal((await s.ai('a1')).status, 200); // 60_000 on a1
        const r = await s.ai('a1');
        assert.equal(r.status, 429); assert.equal(r.body.reason, 'spend_cap'); assert.equal(r.body.error, 'ai_limit_reached');
        assert.equal((await s.ai('a2')).status, 200, 'the same maker\'s other app goes on');
    } finally { await s.close(); }
});

test('the platform backstop still applies to every maker and to apps with no maker', async () => {
    const s = await boot({ appCap: 1_000_000, backstop: 100_000, cost: 0.06 });
    try {
        await s.owners.set('a1', 'maker-a', 'team'); await s.owners.set('b1', 'maker-b', 'team');
        assert.equal((await s.ai('a1')).status, 200); assert.equal((await s.ai('b1')).status, 200); // 120_000 >= 100_000
        for (const app of ['a1', 'b1', 'loose']) { const r = await s.ai(app); assert.equal(r.status, 429, app); assert.equal(r.body.reason, 'platform_ai_cap'); }
    } finally { await s.close(); }
});

test('budgets reset at 00:00 UTC', async () => {
    const s = await boot({ appCap: 1_000_000, budgets: { free: 50_000, pro: 250_000, team: 1_000_000 }, cost: 0.06 });
    try {
        await s.owners.set('a1', 'maker-a', 'free');
        assert.equal((await s.ai('a1')).status, 200);
        assert.equal((await s.ai('a1')).body.reason, 'maker_ai_cap');
        s.setNow(Date.UTC(2026, 11, 18, 23, 59, 59));
        assert.equal((await s.ai('a1')).status, 429, 'still the same UTC day');
        s.setNow(Date.UTC(2026, 11, 19, 0, 0, 1));
        assert.equal((await s.ai('a1')).status, 200, 'a new UTC day');
    } finally { await s.close(); }
});

test('the tier sets the maker budget, and a tier change moves all the maker\'s apps', async () => {
    const s = await boot({ appCap: 10_000_000, budgets: { free: 100_000, pro: 500_000, team: 2_000_000 }, cost: 0.06 });
    try {
        await s.owners.set('a1', 'maker-a', 'free'); await s.owners.set('a2', 'maker-a', 'free');
        await s.ai('a1'); await s.ai('a2'); // 120_000
        assert.equal((await s.ai('a1')).body.reason, 'maker_ai_cap');
        await s.owners.set('a1', 'maker-a', 'pro'); // the backend tells the proxy the account is Pro now
        assert.equal((await s.owners.get('a2')).tier, 'pro');
        assert.equal((await s.ai('a2')).status, 200);
    } finally { await s.close(); }
});

test('the maker is warned once a UTC day past 80%, and the switch turns the budget off', async () => {
    const s = await boot({ appCap: 10_000_000, budgets: { free: 100_000, pro: 500_000, team: 2_000_000 }, cost: 0.03 });
    try {
        await s.owners.set('a1', 'maker-a', 'free');
        await s.ai('a1'); await s.ai('a1');
        assert.equal((await s.warnings.pending()).length, 0, '60% is not yet a warning');
        await s.ai('a1'); // 90_000
        await s.ai('a1'); // 120_000, now refused next time
        const w = await s.warnings.pending();
        assert.equal(w.length, 1);
        assert.deepEqual([w[0].owner, w[0].day, w[0].spentMicros, w[0].budgetMicros], ['maker-a', '2026-12-18', 90_000, 100_000]);
        assert.equal(s.logs.filter((l) => l.includes('"maker_ai_budget"')).length, 1);
        s.setNow(Date.UTC(2026, 11, 19, 1, 0, 0));
        for (let i = 0; i < 3; i++) await s.ai('a1');
        assert.equal((await s.warnings.pending()).length, 2, 'one more on the next day');
    } finally { await s.close(); }
    const off = await boot({ appCap: 10_000_000, budgets: { free: 10_000, pro: 10_000, team: 10_000 }, cost: 0.03, enabled: false });
    try {
        await off.owners.set('a1', 'maker-a', 'free');
        for (let i = 0; i < 3; i++) assert.equal((await off.ai('a1')).status, 200);
        assert.equal((await off.warnings.pending()).length, 0);
    } finally { await off.close(); }
});

test('the platform total is logged and reported once a day at 50% and at 80% of the backstop', async () => {
    const s = await boot({ appCap: 10_000_000, backstop: 1_000_000, cost: 0.2 });
    try {
        await s.ai('loose'); await s.ai('loose');
        assert.equal(s.reports.length, 0, '40%');
        await s.ai('loose');
        assert.deepEqual(s.reports.map((r) => r.flow), ['capacity:platform_ai_50pct']);
        await s.ai('loose');
        assert.deepEqual(s.reports.map((r) => r.flow), ['capacity:platform_ai_50pct', 'capacity:platform_ai_80pct']);
        assert.deepEqual(s.reports[1].ctx, { spent_usd: '0.80', cap_usd: '1.00', day: '2026-12-18' });
        await s.ai('loose');
        assert.equal(s.reports.length, 2, 'each level once a day');
        assert.equal(s.logs.filter((l) => l.includes('"platform_ai_budget"')).length, 2);
    } finally { await s.close(); }
});

test('nextUtcMidnight', () => {
    assert.equal(nextUtcMidnight(Date.UTC(2026, 11, 31, 12)), '2027-01-01T00:00:00.000Z');
});
