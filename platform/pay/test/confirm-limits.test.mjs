// confirm: what each guard in the route is for, one test per guard, so that removing a guard turns a test red.
// Service level (in-memory counters, a small stand-in for the parts of Stripe that confirm reads); the truth harness covers the same route over HTTP.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createPayService } from '../service.js';
import { retrieveCheckoutSession } from '../stripe.js';
import { createLimiter, memoryStore } from '../../vibe-proxy/limits.js';

const SK = ['sk', 'test', 'LIMITSFIXTURE0123456789'].join('_');
const CATALOG = [{ id: 'pro', name: 'Pro plan', amountCents: 1999, currency: 'usd', mode: 'payment', maxQuantity: 3 }];
const appOf = () => ({ enabled: true, domains: [], manifest: { pay: { catalog: CATALOG } } });
const rand = (n) => 'cs_test_' + String(n).padStart(6, '0') + 'Z'.repeat(24);

/** Two apps may share one Stripe account (one key): the stand-in holds one set of sessions for all of them. */
function boot({ limits, secrets, auth, clock = { t: Date.UTC(2026, 9, 5, 12, 0, 10) } } = {}) {
    const now = () => clock.t;
    const store = memoryStore({ now });
    const limiter = createLimiter({ store, now, perIpPerMin: 1e9, perAppPerMin: 1e9, dailyCalls: 1e9 });
    const secretStore = { get: async (appId, name) => (secrets ? secrets[`${appId}:${name}`] : undefined) ?? (name === 'STRIPE_SECRET_KEY' ? SK : undefined) };
    const sessions = new Map(), gets = [], hooks = {};
    let seq = 0;
    const fetchImpl = async (url, init) => {
        const u = new URL(String(url));
        if (init.method === 'POST') {
            const f = Object.fromEntries(new URLSearchParams(init.body));
            const id = `cs_test_REAL${++seq}${'k'.repeat(20)}`;
            sessions.set(id, { id, object: 'checkout.session', status: 'open', payment_status: 'unpaid', mode: 'payment', amount_total: 1999, currency: 'usd', metadata: { vibe_app: f['metadata[vibe_app]'], vibe_item: f['metadata[vibe_item]'], vibe_qty: f['metadata[vibe_qty]'] } });
            return new Response(JSON.stringify({ id, url: `https://checkout.stripe.com/c/pay/${id}` }), { status: 200 });
        }
        const id = decodeURIComponent(u.pathname.split('/').pop());
        gets.push(id);
        hooks.onGet?.(id);
        const s = sessions.get(id);
        if (!s) return new Response(JSON.stringify({ error: { code: 'resource_missing' } }), { status: 404 });
        const paid = s.payment_status === 'paid';
        return new Response(JSON.stringify({ ...s, payment_intent: paid ? { object: 'payment_intent', latest_charge: { object: 'charge', amount: s.amount_total, amount_refunded: s.refunded ? s.amount_total : 0, refunded: !!s.refunded, disputed: false } } : null }), { status: 200 });
    };
    const orders = [];
    const orderStore = {
        async record(r) { if (orders.some((x) => x.appId === r.appId && x.sessionId === r.sessionId)) return { created: false }; orders.push(r); return { created: true }; },
        async getBySession({ appId, sessionId }) { const o = orders.find((x) => x.appId === appId && x.sessionId === sessionId); return o ? { ...o } : null; },
        async claim({ appId, sessionId, claimHash }) { const o = orders.find((x) => x.appId === appId && x.sessionId === sessionId); if (!o || o.claimHash) return false; o.claimHash = claimHash; return true; },
        async listForUser() { return []; },
    };
    const svc = createPayService({ secretStore, limiter, limiterStore: store, orderStore, auth, fetchImpl, baseDomain: 'vibebuild.cc', now, limits });
    const checkout = async (appId = 'shop', ip = '1.1.1.1') => {
        const r = await svc.checkout({ appId, app: appOf(), ip, body: { item: 'pro' } });
        assert.equal(r.status, 200);
        return /(cs_test_[A-Za-z0-9]+)/.exec(r.body.url)[1];
    };
    // the same browser each time: it keeps the claim a first paid confirm hands out and sends it back (as the SDK does); browser: a name for another one
    const claims = new Map();
    const confirm = async (sessionId, { appId = 'shop', ip = '1.1.1.1', bearer, browser = 'b1' } = {}) => {
        const k = `${browser}:${appId}:${sessionId}`;
        const r = await svc.confirm({ appId, app: appOf(), ip, bearer, body: { sessionId, ...(claims.has(k) ? { claim: claims.get(k) } : {}) } });
        if (r.body?.claim) claims.set(k, r.body.claim);
        return r;
    };
    return { svc, sessions, gets, orders, store, clock, checkout, confirm, hooks, pay: (id) => { sessions.get(id).payment_status = 'paid'; sessions.get(id).status = 'complete'; } };
}

test('MF-B: a flood of random well-formed ids from many IPv6 /64s or ten IPv4 addresses cannot make the next real buyer wait; Stripe calls stay bounded', async () => {
    const { checkout, confirm, pay, gets, store, orders } = boot();
    const real = await checkout(); pay(real);            // an issued session whose webhook has not arrived yet
    const heldId = await checkout(); pay(heldId);        // an issued session the webhook already recorded
    await confirm(heldId, { ip: '3.3.3.3' }); gets.length = 0;
    let first429 = -1;
    for (let i = 0; i < 1300; i++) {
        const r = await confirm(rand(i), { ip: `2001:db8:${i.toString(16)}::1` });   // each from a /64 of its own
        if (r.status === 429 && first429 < 0) first429 = i;
    }
    for (let i = 0; i < 1300; i++) await confirm(rand(5000 + i), { ip: `20.0.0.${i % 10}` }); // and ten IPv4 addresses (120 an hour each)
    assert.ok(first429 >= 0 && first429 < 400, 'the flood itself is bounded and told to wait');
    assert.ok(gets.length <= 20, `unknown ids use at most 20 Stripe lookups an hour in total (saw ${gets.length})`);
    const r = await confirm(real, { ip: '5.5.5.5' });
    assert.deepEqual([r.status, r.body.paid, r.body.state], [200, true, 'paid'], 'a real buyer is still served');
    const h = await confirm(heldId, { ip: '5.5.5.6' });
    assert.deepEqual([h.status, h.body.paid], [200, true], 'and so is one whose order is already held');
    assert.ok(gets.length <= 21 + 1, 'the real lookups are on top of the bounded unknown ones');
    assert.equal(orders.filter((o) => o.sessionId === real).length, 1);
    assert.ok(store);
});

test('MF-B: ids that cost no Stripe call (the wrong key mode) are bounded too, and still never touch the budget of ids this app issued', async () => {
    const { confirm, checkout, pay, gets } = boot();
    const real = await checkout(); pay(real);
    let served = 0;
    for (let i = 0; i < 1300; i++) { const r = await confirm('cs_live_' + String(i).padStart(6, '0') + 'Y'.repeat(24), { ip: `2001:db8:${(i + 7000).toString(16)}::1` }); if (r.status === 200) served += 1; }
    assert.ok(served <= 300, `at most 300 unknown ids an hour are answered per app (saw ${served})`);
    assert.equal(gets.length, 0, 'and none of them reached Stripe');
    assert.equal((await confirm(real, { ip: '6.6.6.6' })).body.paid, true);
});

test('unknown ids have their own Stripe budget per app: the 21st lookup in an hour is refused, another app is unaffected, the next hour resets', async () => {
    const { confirm, gets, clock } = boot({ limits: { unissuedLookupsPerIpPerHour: 1000 } });
    const st = [];
    for (let i = 0; i < 25; i++) st.push((await confirm(rand(i), { ip: `9.9.${i}.1` })).status);
    assert.equal(gets.length, 20);
    assert.deepEqual([st[19], st[20]], [200, 429]);
    assert.equal((await confirm(rand(99), { appId: 'shop2', ip: '9.9.1.1' })).status, 200, 'another app has its own budget');
    clock.t += 3_600_000;
    assert.equal((await confirm(rand(100), { ip: '9.9.1.2' })).status, 200);
});

test('the budget of unknown ids per client is 5 an hour, and an IPv6 client is one client per /64', async () => {
    const { confirm, gets } = boot();
    const st = []; for (let i = 0; i < 8; i++) st.push((await confirm(rand(i), { ip: `2001:db8:aaaa:1::${(i + 1).toString(16)}` })).status); // 8 addresses, one /64
    assert.deepEqual(st, [200, 200, 200, 200, 200, 429, 429, 429]);
    assert.equal(gets.length, 5);
    assert.equal((await confirm(rand(50), { ip: '2001:db8:aaaa:2::1' })).status, 200, 'the next /64 is a different client');
    assert.equal((await confirm(rand(51), { ip: '2001:DB8:AAAA:0001:0:0:0:99' })).status, 429, 'the same /64 written another way is still the same client');
});

test('the per-client confirm cap counts an IPv6 /64 once however the address varies, and an IPv4 address on its own', async () => {
    const { confirm, checkout, pay } = boot({ limits: { confirmPerIpPerHour: 4 } });
    const id = await checkout(); pay(id);
    const st = []; for (let i = 0; i < 6; i++) st.push((await confirm(id, { ip: `2001:db8:bbbb:7:${i}::${i + 1}` })).status);
    assert.deepEqual(st, [200, 200, 200, 200, 429, 429]);
    assert.equal((await confirm(id, { ip: '2001:db8:bbbb:8::1' })).status, 200);
    const v4 = []; for (let i = 0; i < 5; i++) v4.push((await confirm(id, { ip: `7.7.7.${i}` })).status);
    assert.deepEqual(v4, [200, 200, 200, 200, 200], 'IPv4 addresses are not merged');
});

test('SF3: the answer cache is per app: a second app on the same Stripe account is never served the first app\'s paid session', async () => {
    const { confirm, checkout, pay, gets } = boot({ limits: { stateCacheMs: 30_000 } });
    const id = await checkout('shop'); pay(id);
    const a = await confirm(id, { appId: 'shop' });
    assert.deepEqual([a.status, a.body.paid], [200, true]);
    const b = await confirm(id, { appId: 'shop2', ip: '2.2.2.2' });
    assert.deepEqual([b.status, b.body], [200, { paid: false, state: 'unknown' }], 'the other app gets unknown, not the cached paid');
    assert.equal(gets.length, 2, 'it was looked up for the other app, not answered from the first app\'s cache');
    const a2 = await confirm(id, { appId: 'shop' });
    assert.equal(a2.body.paid, true); assert.equal(gets.length, 2, 'the first app still hits its own cache');
});

test('SF3: a bearer token that cannot be checked (the auth store fails) is a 503, never an anonymous answer; one that is simply stale is anonymous', async () => {
    let mode = 'throw';
    const auth = { verifySession: async () => { if (mode === 'throw') throw new Error('db down'); return { ok: false }; } };
    const { confirm, checkout, pay } = boot({ auth });
    const id = await checkout(); pay(id);
    const r = await confirm(id, { bearer: 'some.token' });
    assert.deepEqual([r.status, r.body], [503, { error: 'unavailable' }]);
    mode = 'stale';
    const s = await confirm(id, { bearer: 'some.token' });
    assert.deepEqual([s.status, s.body.paid], [200, true]);
});

test('SF5: the cached answer is reused for at most 30 seconds, whatever the configured value', async () => {
    const { confirm, checkout, pay, sessions, clock, gets } = boot({ limits: { stateCacheMs: 300_000 } });
    const id = await checkout(); pay(id);
    assert.equal((await confirm(id)).body.state, 'paid');
    sessions.get(id).refunded = true;
    clock.t += 29_000;
    assert.equal((await confirm(id)).body.state, 'paid', 'inside 30 seconds the cache answers');
    clock.t += 2_000;
    assert.equal((await confirm(id)).body.state, 'refunded', 'after 30 seconds it asks Stripe again');
    assert.equal(gets.length, 2);
});

test('Stripe answering with a different session than the one asked for is a bad response, never an answer for the asked id', async () => {
    const mk = (id) => async () => new Response(JSON.stringify({ object: 'checkout.session', id, payment_status: 'paid' }), { status: 200 });
    const ask = 'cs_test_' + 'a'.repeat(30);
    assert.equal((await retrieveCheckoutSession({ secretKey: SK, id: ask, fetchImpl: mk(ask) })).ok, true);
    assert.deepEqual(await retrieveCheckoutSession({ secretKey: SK, id: ask, fetchImpl: mk('cs_test_' + 'b'.repeat(30)) }), { ok: false, code: 'stripe_bad_response' });
});

test('ids this app issued share one confirm counter per app and hour (1200 by default), which another app and the next hour do not share', async () => {
    const { confirm, checkout, pay, clock } = boot({ limits: { confirmPerAppPerHour: 3 } });
    const id = await checkout(); pay(id);
    const st = []; for (let i = 0; i < 5; i++) st.push(await confirm(id, { ip: `4.4.4.${i}` }));
    assert.deepEqual(st.map((r) => r.status), [200, 200, 200, 429, 429]);
    assert.equal(st[3].body.error, 'pay_rate_limited_hour'); assert.ok(Number(st[3].headers['retry-after']) > 0);
    assert.equal((await confirm(rand(1), { ip: '4.4.4.9' })).status, 200, 'an unknown id has a counter of its own');
    clock.t += 3_600_000;
    assert.equal((await confirm(id, { ip: '4.4.4.8' })).status, 200);
});
