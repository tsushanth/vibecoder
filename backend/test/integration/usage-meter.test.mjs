import '../helpers/env.mjs';
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import { listen } from '../helpers/http.mjs';
const { createUsageMeterRouter } = await import('../../routes/usageMeter.routes.js');
const { readUsageMeter } = await import('../../services/usageMeter.js');

// GET /api/usage: the signed-in person's own fair-use numbers (builds today, tweaks on one project), read from the same counters the
// limits use (services/fairUse.js). Behind VIBEBUILD_USAGE_METER (off = 404).

const NOW = new Date(Date.UTC(2026, 10, 29, 15, 30));
const PID = '11111111-2222-3333-4444-555555555555';
const tokens = { 'tok-a': 'user-a', 'tok-b': 'user-b' };
const lookup = async (req) => {
    const t = (req.headers.authorization || '').replace('Bearer ', '');
    if (t === 'tok-down') return { state: 'unavailable' };
    return tokens[t] ? { state: 'ok', user: { id: tokens[t] } } : { state: t ? 'invalid' : 'none' };
};
const seen = { lookups: 0, meter: [] };
let meterImpl;
const meter = async (uid, pid, now) => { seen.meter.push([uid, pid]); return meterImpl(uid, pid, now); };
let flag = true; let allFree = true; let srv;
before(async () => {
    const app = express();
    app.use('/api/usage', createUsageMeterRouter({
        lookup: async (r) => { seen.lookups++; return lookup(r); }, meter, enabled: () => flag, allFree: () => allFree, maxPerMinute: 1000, now: () => NOW,
    }));
    srv = await listen(app);
});
after(() => srv.close());
const reset = () => { seen.lookups = 0; seen.meter.length = 0; flag = true; allFree = true; meterImpl = async () => ({ builds: { used: 4, limit: 30, left: 26, resetsAt: '2026-11-30T00:00:00.000Z' } }); };
const get = (qs = '', { token = 'tok-a' } = {}) => fetch(`${srv.base}/api/usage${qs}`, { headers: token ? { authorization: `Bearer ${token}` } : {} });

test('flag off: 404 and nothing is looked up (the endpoint does not exist yet)', async () => {
    reset(); flag = false;
    const r = await get();
    assert.equal(r.status, 404); assert.deepEqual(await r.json(), { error: 'not_found' });
    assert.equal(seen.lookups, 0); assert.equal(seen.meter.length, 0);
});

test('plans mode (VIBEBUILD_ALL_FREE off): the meter only describes the fair-use caps, so 404', async () => {
    reset(); allFree = false;
    assert.equal((await get()).status, 404);
    assert.equal(seen.meter.length, 0);
});

test('no token, a bad token and an anonymous chat id get nothing; a sign-in outage is 503, not 401', async () => {
    reset();
    assert.equal((await get('', { token: null })).status, 401);
    assert.equal((await get('?userId=tg:123', { token: 'tok-bogus' })).status, 401);
    const down = await get('', { token: 'tok-down' });
    assert.equal(down.status, 503); assert.equal((await down.json()).error, 'auth_unavailable');
    assert.equal(seen.meter.length, 0);
});

test('a signed-in person gets their own numbers; a userId in the query is ignored', async () => {
    reset();
    const r = await get('?userId=user-b');
    assert.equal(r.status, 200);
    assert.equal(r.headers.get('cache-control'), 'no-store');
    const b = await r.json();
    assert.equal(b.ok, true);
    assert.deepEqual(b.builds, { used: 4, limit: 30, left: 26, resetsAt: '2026-11-30T00:00:00.000Z' });
    assert.equal('tweaks' in b, false);
    assert.deepEqual(seen.meter, [['user-a', null]]);
    assert.equal(b.now, NOW.toISOString());
});

test('projectId adds the tweaks left on that project; a malformed one is 400 before anything is read', async () => {
    reset();
    meterImpl = async (_u, pid) => ({ builds: { used: 1, limit: 30, left: 29, resetsAt: 'x' }, ...(pid && { tweaks: { used: 7, limit: 50, left: 43 } }) });
    const r = await get(`?projectId=${PID}`);
    assert.equal(r.status, 200);
    assert.deepEqual((await r.json()).tweaks, { used: 7, limit: 50, left: 43 });
    assert.deepEqual(seen.meter, [['user-a', PID]]);
    seen.meter.length = 0;
    for (const bad of ['?projectId=../etc', '?projectId=a', `?projectId=${PID}&projectId=${PID}`, '?projectId[]=x']) assert.equal((await get(bad)).status, 400, bad);
    assert.equal(seen.meter.length, 0);
});

test('the answer carries no identifiers: not the person, not the project', async () => {
    reset();
    meterImpl = async () => ({ builds: { used: 1, limit: 30, left: 29, resetsAt: 'x' }, tweaks: { used: 1, limit: 50, left: 49 } });
    const text = await (await get(`?projectId=${PID}`)).text();
    assert.ok(!text.includes('user-a')); assert.ok(!text.includes(PID));
});

test('a failed count is passed on as unknown (null), never as zero used', async () => {
    reset();
    meterImpl = async () => ({ builds: { used: null, limit: 30, left: null, resetsAt: '2026-11-30T00:00:00.000Z' } });
    const b = await (await get()).json();
    assert.equal(b.builds.used, null); assert.equal(b.builds.left, null); assert.equal(b.builds.limit, 30);
});

test('a throwing meter is a 503 with a plain code, not a stack', async () => {
    reset();
    meterImpl = async () => { throw new Error('boom'); };
    const r = await get();
    assert.equal(r.status, 503); assert.deepEqual(await r.json(), { error: 'usage_unavailable' });
});

// ---- the service: same counters as the limits -------------------------------------------------------------------------------------

const counts = (today, tweaks) => ({ countToday: async (u, a) => { assert.equal(a, 'generation'); return typeof today === 'function' ? today(u) : today; }, countTweaks: async () => tweaks });

test('service: builds used and left come from the generation count against the fair-use daily limit, reset at the next UTC midnight', async () => {
    const m = await readUsageMeter('u1', null, NOW, counts(4, 0), { VIBEBUILD_FAIR_USE_DAILY_GENERATIONS: '30' });
    assert.deepEqual(m, { builds: { used: 4, limit: 30, left: 26, resetsAt: '2026-11-30T00:00:00.000Z' } });
});

test('service: the limit follows the same environment values the guard reads, and left never goes below zero', async () => {
    const m = await readUsageMeter('u1', null, NOW, counts(35, 0), { VIBEBUILD_FAIR_USE_DAILY_GENERATIONS: '30', VIBEBUILD_FAIR_USE_TWEAKS_PER_PROJECT: '12' });
    assert.equal(m.builds.left, 0); assert.equal(m.builds.limit, 30);
    const t = await readUsageMeter('u1', PID, NOW, counts(1, 20), { VIBEBUILD_FAIR_USE_TWEAKS_PER_PROJECT: '12' });
    assert.deepEqual(t.tweaks, { used: 20, limit: 12, left: 0 });
});

test('service: tweaks have no reset time (the limit is for the life of the project)', async () => {
    const t = await readUsageMeter('u1', PID, NOW, counts(0, 3), {});
    assert.deepEqual(t.tweaks, { used: 3, limit: 50, left: 47 });
    assert.equal('resetsAt' in t.tweaks, false);
});

test('service: a failed lookup (null) gives used and left null, with the limit still shown', async () => {
    const m = await readUsageMeter('u1', PID, NOW, counts(null, null), {});
    assert.deepEqual(m.builds, { used: null, limit: 30, left: null, resetsAt: '2026-11-30T00:00:00.000Z' });
    assert.deepEqual(m.tweaks, { used: null, limit: 50, left: null });
});

test('service: the demo placeholder id and a missing id count as nothing used, and nothing is looked up', async () => {
    let called = 0;
    const c = { countToday: async () => { called++; return 9; }, countTweaks: async () => { called++; return 9; } };
    assert.equal((await readUsageMeter('demo-user', PID, NOW, c, {})).builds.used, 0);
    assert.equal(called, 0);
});

test('service: the counts are the ones the limits use (fairUse.js exports)', async () => {
    const fair = await import('../../services/fairUse.js');
    assert.equal(typeof fair.countTodayUsage, 'function'); assert.equal(typeof fair.countProjectTweaks, 'function');
    const svc = await import('node:fs').then((fs) => fs.readFileSync(new URL('../../services/usageMeter.js', import.meta.url), 'utf8'));
    assert.match(svc, /countTodayUsage/); assert.match(svc, /countProjectTweaks/); assert.match(svc, /fairUseConfig/);
    assert.doesNotMatch(svc, /\.from\(/, 'the meter has no query of its own: one source of truth');
});
