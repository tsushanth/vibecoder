// The per-maker AI budget, backend side: every registration tells the proxy who made the app and their tier, the tier sweep keeps the
// tier current, and the "80% used" notices the proxy queues are sent once and marked sent. Fakes only.
import test from 'node:test';
import assert from 'node:assert/strict';
import { registerDeployedApp, ownerFor } from '../../services/appRegistry.js';
import { syncTierLimitsForUser } from '../../services/tierSync.js';
import { createUnknownApps } from '../../lib/proxyUnknownApps.js';
import { ProxyAdminError, createProxyAdmin } from '../../services/proxyAdmin.js';
import { sendMakerAiNotices, makerAiNotice, startMakerAiNotices } from '../../services/makerAiNotices.js';

const PID = '0e537567-147f-47f8-975a-890e1a4fb78f';
const fake = (over = {}) => {
    const calls = [];
    return {
        configured: true, calls,
        ensureApp: async (a) => { calls.push(['ensure', a]); }, setEnabled: async (a, e) => { calls.push(['enabled', a, e]); }, setManifest: async () => {},
        setMaker: async () => {}, setOwner: async (a, o, t) => { calls.push(['owner', a, o, t]); if (over.owner) throw over.owner; },
        getLimits: async () => ({ defaults: {}, overrides: {} }), setLimits: async () => {},
    };
};

test('registration tells the proxy the owner and tier before the app is enabled; an unknown owner is cleared', async () => {
    const p = fake();
    assert.equal(await registerDeployedApp(p, 'my-shop', () => {}, { projectId: PID, makerEmail: null, owner: { owner: 'user-1', tier: 'pro' } }), true);
    assert.deepEqual(p.calls, [['ensure', 'my-shop'], ['owner', 'my-shop', 'user-1', 'pro'], ['enabled', 'my-shop', true]]);
    const q = fake();
    await registerDeployedApp(q, 'my-shop', () => {}, { projectId: PID, makerEmail: null, owner: null });
    assert.deepEqual(q.calls[1], ['owner', 'my-shop', null, 'free']);
});

test('an owner failure never fails a registration; an old proxy without the route (404) is not logged', async () => {
    const logs = [];
    assert.equal(await registerDeployedApp(fake({ owner: new ProxyAdminError(404, 'not_found') }), 'my-shop', (m) => logs.push(m), { projectId: PID, makerEmail: null, owner: { owner: 'u', tier: 'free' } }), true);
    assert.equal(logs.length, 0);
    assert.equal(await registerDeployedApp(fake({ owner: new ProxyAdminError(0, 'timeout') }), 'my-shop', (m) => logs.push(m), { projectId: PID, makerEmail: null, owner: { owner: 'u', tier: 'free' } }), true);
    assert.deepEqual(logs, ['[proxy] owner failed app=my-shop code=timeout']);
});

test('ownerFor reads the creator and their effective tier, never an email', async () => {
    const db = { from: () => ({ select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: { creator_id: 'user-9' } }) }) }) }) };
    assert.deepEqual(await ownerFor(PID, { supabase: db, getStatus: async () => ({ tier: 'pro' }) }), { owner: 'user-9', tier: 'pro' });
    assert.deepEqual(await ownerFor(PID, { supabase: db, getStatus: async () => ({ tier: 'weird' }) }), { owner: 'user-9', tier: 'free' });
    const none = { from: () => ({ select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: null }) }) }) }) };
    assert.equal(await ownerFor(PID, { supabase: none, getStatus: async () => ({ tier: 'pro' }) }), null);
});

test('the tier sweep moves the owner rows to the account\'s current tier', async () => {
    const p = fake();
    const supabase = { from: () => ({ select: () => ({ eq: () => ({ eq: async () => ({ data: [{ subdomain: 'shop-one' }, { subdomain: 'shop-two' }], error: null }) }) }) }) };
    await syncTierLimitsForUser({ supabase, proxyAdmin: p, userId: 'user-1', getStatus: async () => ({ tier: 'team' }), log: () => {} });
    assert.deepEqual(p.calls.filter((c) => c[0] === 'owner'), [['owner', 'shop-one', 'user-1', 'team'], ['owner', 'shop-two', 'user-1', 'team']]);
});

test('the tier sweep sends no owner write for an app the proxy does not know (getLimits 404 unknown_app)', async () => {
    const p = fake();
    p.getLimits = async (a) => { if (a === 'never-registered') throw new ProxyAdminError(404, 'unknown_app'); return { defaults: {}, overrides: {} }; };
    const supabase = { from: () => ({ select: () => ({ eq: () => ({ eq: async () => ({ data: [{ subdomain: 'shop-one' }, { subdomain: 'never-registered' }], error: null }) }) }) }) };
    await syncTierLimitsForUser({ supabase, proxyAdmin: p, userId: 'user-1', getStatus: async () => ({ tier: 'pro' }), log: () => {} });
    assert.deepEqual(p.calls.filter((c) => c[0] === 'owner'), [['owner', 'shop-one', 'user-1', 'pro']]);
});

test('the tier sweep remembers an unknown app: no proxy call until the TTL ends or the app is registered; known apps are always synced', async () => {
    let t = 1_000;
    const unknown = createUnknownApps({ ttlMs: 60_000, now: () => t });
    const gets = [];
    const p = fake();
    let registered = false;
    p.getLimits = async (a) => { gets.push(a); if (a === 'old-site' && !registered) throw new ProxyAdminError(404, 'unknown_app'); return { defaults: {}, overrides: {} }; };
    const supabase = { from: () => ({ select: () => ({ eq: () => ({ eq: async () => ({ data: [{ subdomain: 'shop-one' }, { subdomain: 'old-site' }], error: null }) }) }) }) };
    const sweep = () => syncTierLimitsForUser({ supabase, proxyAdmin: p, userId: 'user-1', getStatus: async () => ({ tier: 'pro' }), log: () => {}, unknown });
    const owners = () => p.calls.filter((c) => c[0] === 'owner').map((c) => c[1]);

    await sweep();
    assert.deepEqual(gets, ['shop-one', 'old-site']);
    await sweep();                                   // old-site skipped: one call for shop-one only, no owner write for old-site
    assert.deepEqual(gets, ['shop-one', 'old-site', 'shop-one']);
    assert.deepEqual(owners(), ['shop-one', 'shop-one']);

    t += 60_001;                                     // TTL over: asked once more, still unknown, remembered again
    await sweep();
    assert.deepEqual(gets.slice(3), ['shop-one', 'old-site']);

    // re-published: registration forgets the miss, so the very next sweep syncs it (limits and owner)
    registered = true;
    const realUnknown = (await import('../../lib/proxyUnknownApps.js')).unknownApps;
    realUnknown.add('old-site');
    await registerDeployedApp(fake(), 'old-site', () => {}, { projectId: PID, makerEmail: null, owner: null });
    assert.equal(realUnknown.has('old-site'), false);
    unknown.forget('old-site');                      // the same call the registry makes, on this test's own cache
    await sweep();
    assert.deepEqual(gets.slice(5), ['shop-one', 'old-site']);
    assert.deepEqual(owners().slice(-2), ['shop-one', 'old-site']);
});

test('the unknown-app cache expires entries and stays bounded', () => {
    let t = 0;
    const c = createUnknownApps({ ttlMs: 10, now: () => t, max: 2 });
    c.add('a'); c.add('b');
    assert.equal(c.has('a'), true);
    c.add('c');                                      // over max: the oldest entry goes
    assert.equal(c.has('a'), false); assert.equal(c.size, 2);
    t = 11;
    assert.equal(c.has('b'), false); assert.equal(c.has('c'), false);
});

test('the notice says how much of the budget is used and when AI starts again', () => {
    assert.deepEqual(makerAiNotice({ spentMicros: 1_000_000, budgetMicros: 1_250_000 }), {
        title: 'Your apps used 80% of today\'s AI budget',
        body: '$1.00 of $1.25 so far today, across all your apps. When it runs out, AI features in your apps pause until 00:00 UTC.',
    });
});

test('queued notices are sent on the maker channel and marked sent, even when sending fails', async () => {
    const sent = []; const acked = [];
    const proxyAdmin = { configured: true, makerAiWarnings: async () => [{ owner: 'user-1', day: '2026-12-18', spentMicros: 200_000, budgetMicros: 250_000 }, { owner: 'user-2', day: '2026-12-18', spentMicros: 1, budgetMicros: 1 }], ackMakerAiWarning: async (o, d) => { acked.push([o, d]); } };
    const send = async (userId, title, body, data) => { if (userId === 'user-2') throw new Error('no device'); sent.push([userId, title, data.kind]); };
    assert.deepEqual(await sendMakerAiNotices({ proxyAdmin, send, log: () => {} }), { sent: 1 });
    assert.deepEqual(sent, [['user-1', 'Your apps used 80% of today\'s AI budget', 'other']]);
    assert.deepEqual(acked, [['user-1', '2026-12-18'], ['user-2', '2026-12-18']]);
    assert.equal(startMakerAiNotices({ proxyAdmin, send, env: { MAKER_AI_NOTICES_ENABLED: 'false' } }), null, 'the off switch');
});

test('the proxy admin client calls the owner and warning routes', async () => {
    const seen = [];
    const fetchImpl = async (url, init) => { seen.push([init.method, String(url).replace('https://proxy.test', ''), init.body ? JSON.parse(init.body) : undefined]); return String(url).endsWith('/warnings') ? new Response(JSON.stringify({ warnings: [{ owner: 'u', day: '2026-12-18' }] }), { status: 200 }) : new Response(null, { status: 204 }); };
    const a = createProxyAdmin({ baseUrl: 'https://proxy.test', token: 't'.repeat(40), fetchImpl });
    await a.setOwner('my-shop', 'user-1', 'pro');
    assert.deepEqual(await a.makerAiWarnings(), [{ owner: 'u', day: '2026-12-18' }]);
    await a.ackMakerAiWarning('u', '2026-12-18');
    assert.deepEqual(seen, [['POST', '/admin/apps/my-shop/owner', { owner: 'user-1', tier: 'pro' }], ['GET', '/admin/maker-ai/warnings', undefined], ['POST', '/admin/maker-ai/warnings/ack', { owner: 'u', day: '2026-12-18' }]]);
});
