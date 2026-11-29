// Cross-tenant rows for POST /<app>/pay/confirm with PAY_VERIFY_ENABLED on (the main matrix runs with the flag off, as production does).
// Two tenants on the real proxy over a scratch Postgres; Stripe answers from this file. Attacker = a visitor or user of app A, victim = app B.
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startPlatform } from '../harness.mjs';

const SK_A = ['sk', 'test', 'GATEKEYAAAA0123456789'].join('_'), SK_B = ['sk', 'test', 'GATEKEYBBBB0123456789'].join('_');
const WH = ['whsec', 'gate', 'confirm', 'fixture'].join('_');
const CATALOG = [{ id: 'pro', name: 'Pro', amountCents: 1999, currency: 'usd', mode: 'payment' }];
const SID_B = 'cs_test_' + 'B'.repeat(40), SID_B_USER = 'cs_test_' + 'U'.repeat(40);
let P, skip, restricted = false;
const sessions = new Map(), stripeGets = [];
const session = (id, app, ref) => ({ id, object: 'checkout.session', mode: 'payment', status: 'complete', payment_status: 'paid', livemode: false, amount_total: 1999, currency: 'usd', client_reference_id: ref ?? null, metadata: { vibe_app: app, vibe_item: 'pro', vibe_qty: '1' }, payment_intent: { id: 'pi_1', object: 'payment_intent', latest_charge: { id: 'ch_1', object: 'charge', amount: 1999, amount_refunded: 0, refunded: false, disputed: false } } });

before(async () => {
    P = await startPlatform({
        env: { PAY_VERIFY_ENABLED: 'true', PAY_STATE_CACHE_MS: '0' },
        fetchHook: async (u, init) => {
            if (!u.startsWith('https://api.stripe.com/v1/checkout/sessions/')) return null;
            const id = decodeURIComponent(new URL(u).pathname.split('/').pop());
            stripeGets.push({ id, key: String(init.headers?.authorization || init.headers?.Authorization || '') });
            if (restricted) return new Response('{}', { status: 403 });
            const s = sessions.get(id);
            return s ? new Response(JSON.stringify(s), { status: 200, headers: { 'content-type': 'application/json' } }) : new Response('{}', { status: 404 });
        },
    });
    if (P.unavailable) { skip = P.unavailable; return; }
    for (const [app, key] of [['gate-a', SK_A], ['gate-b', SK_B]]) {
        await P.stores.upsertApp({ appId: app, enabled: true }); await P.stores.setManifest(app, { pay: { catalog: CATALOG } });
        await P.stores.secretStore.set(app, 'STRIPE_SECRET_KEY', key); await P.stores.secretStore.set(app, 'STRIPE_WEBHOOK_SECRET', WH);
    }
    await P.stores.upsertApp({ appId: 'gate-nokey', enabled: true }); await P.stores.setManifest('gate-nokey', { pay: { catalog: CATALOG } });
});
after(async () => { if (P && !P.unavailable) await P.stop(); });
const t = (n, f) => test(n, async (c) => { if (skip) return c.skip(skip); stripeGets.length = 0; restricted = false; await f(c); });
const confirm = (app, sessionId, token) => P.call(`/${app}/pay/confirm`, { body: { sessionId }, token });

t('another tenant\'s paid session id is never paid for this app, is not recorded for it, and is looked up only with this app\'s own key', async () => {
    sessions.set(SID_B, session(SID_B, 'gate-b'));
    const r = await confirm('gate-a', SID_B);
    assert.deepEqual([r.status, r.json], [200, { paid: false, state: 'unknown' }]);
    assert.deepEqual(stripeGets.map((g) => g.key), [`Bearer ${SK_A}`]);
    assert.equal((await P.db.pool.query("select count(*)::int n from platform.orders where app_id = 'gate-a'")).rows[0].n, 0);
});

t('the owning app confirms its own session, and a signed-in buyer\'s order is shown only to that buyer', async () => {
    const u1 = await P.signIn('gate-b', 'buyer1@gate.test'), u2 = await P.signIn('gate-b', 'buyer2@gate.test'), other = await P.signIn('gate-a', 'buyer1@gate.test');
    sessions.set(SID_B, session(SID_B, 'gate-b'));
    assert.equal((await confirm('gate-b', SID_B)).json.paid, true, 'an anonymous order is shown to whoever holds the id');
    sessions.set(SID_B_USER, session(SID_B_USER, 'gate-b', u1.user.id));
    assert.deepEqual([(await confirm('gate-b', SID_B_USER)).status, (await confirm('gate-b', SID_B_USER)).json.error], [401, 'unauthorized']);
    assert.equal((await confirm('gate-b', SID_B_USER, u2.token)).status, 403);
    assert.equal((await confirm('gate-b', SID_B_USER, other.token)).status, 401, 'a token minted for the other app is simply not a sign-in here');
    assert.equal((await confirm('gate-b', SID_B_USER, u1.token)).json.paid, true);
    assert.equal((await confirm('gate-a', SID_B_USER, u1.token)).json.paid, false, 'and not on the other app');
});

t('no key: nothing can be vouched for (pending, no Stripe call); a key Stripe refuses (restricted without read): an error, never paid', async () => {
    const none = await confirm('gate-nokey', SID_B);
    assert.deepEqual([none.status, none.json], [200, { paid: false, state: 'pending' }]);
    assert.equal(stripeGets.length, 0);
    restricted = true;
    const r = await confirm('gate-b', SID_B);
    assert.deepEqual([r.status, r.json.error], [502, 'stripe_key_invalid']);
});

t('unknown app, malformed ids and wrong methods: no Stripe call, no recorded order', async () => {
    assert.equal((await confirm('no-such-app', SID_B)).status, 404);
    for (const bad of ['x', '', 'cs_', 'cs_test_../../x', null, 5, `cs_${'a'.repeat(300)}`]) assert.equal((await confirm('gate-a', bad)).status, 400);
    assert.equal((await P.call('/gate-a/pay/confirm', { method: 'GET' })).status, 405);
    assert.equal(stripeGets.length, 0);
});
