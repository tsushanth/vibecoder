// Optional end-to-end run against REAL Stripe in test mode. Skipped unless STRIPE_TEST_KEY holds a test-mode key (sk_test_ or
// rk_test_); a live key is refused. It needs a local Postgres like pay-e2e.test.mjs. What it proves: a creator-stored key and catalog
// make a real Checkout Session (amount, currency, metadata as stored), an app without a key answers 424 stripe_key_missing (the
// production failure of 28 Nov 2026), and a signed checkout.session.completed for that session records exactly one order.
// No card is charged: a Checkout Session cannot be paid without a browser, so the webhook event is built from the real session
// with payment_status 'paid' and signed with the app's own webhook secret.
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { scratchDb, masterKey } from '../../store/test/helpers.mjs';
import { startServer } from '../../proxy-app/start.js';
import { createPgStores } from '../../store/pg.js';
import { loadConfig } from '../../proxy-app/config.js';

const KEY = process.env.STRIPE_TEST_KEY || '';
const SKIP = !/^(sk|rk)_test_/.test(KEY) ? 'set STRIPE_TEST_KEY to a Stripe test-mode key to run this' : null;
const WH = ['whsec', 'local', 'testmode', '0123'].join('_');
const CATALOG = [
    { id: 'premium-date-pass', name: 'Premium date pass', amountCents: 399, currency: 'usd', mode: 'payment', maxQuantity: 1 },
    { id: 'pro', name: 'EntryScan Pro', amountCents: 900, currency: 'usd', mode: 'subscription', interval: 'month' },
    { id: 'lifetime', name: 'Lifetime use', amountCents: 1500, currency: 'gbp', mode: 'payment' },
];
let db, skip = SKIP, srv, MK;
const fetchImpl = async (url, init) => (String(url).startsWith('https://api.stripe.com/') ? fetch(url, init) : new Response('{}', { status: 200 }));

before(async () => {
    if (skip) return;
    db = await scratchDb(); if (db.unavailable) { skip = db.unavailable; return; }
    MK = masterKey();
    const stores = createPgStores({ pool: db.pool, masterKey: MK });
    for (const a of ['tm-shop', 'tm-nokey']) { await stores.upsertApp({ appId: a, enabled: true, domains: [] }); await stores.setManifest(a, { pay: { catalog: CATALOG } }); }
    await stores.secretStore.set('tm-shop', 'STRIPE_SECRET_KEY', KEY);
    await stores.secretStore.set('tm-shop', 'STRIPE_WEBHOOK_SECRET', WH);
    const cfg = loadConfig({ DATABASE_URL: 'postgres://unused/x', VIBE_MASTER_KEY: MK, OPENROUTER_API_KEY: 'sk-or-v1-FAKE', BASE_DOMAIN: 'vibebuild.cc', PORT: '8080', PROXY_ADMIN_TOKEN: 'admin-' + 'z'.repeat(40), RESEND_API_KEY: 're_testkey12345', AUTH_MAIL_FROM: 'login@mail.vibebuild.cc', PER_IP_PER_MIN: '1000' });
    srv = await startServer(cfg, { pool: db.pool, listenPort: 0, fetchImpl });
});
after(async () => { await srv?.close(); if (db && !db.unavailable) await db.cleanup(); });
const t = (n, f) => test(n, async (c) => { if (skip) return c.skip(skip); await f(c); });
let ipn = 10;
const post = (path, body, headers = {}) => fetch(`http://127.0.0.1:${srv.port}${path}`, { method: 'POST', headers: { 'content-type': 'application/json', 'fly-client-ip': `9.8.${++ipn}.1`, ...headers }, body: typeof body === 'string' ? body : JSON.stringify(body) });

t('an app without a stored Stripe key answers 424 stripe_key_missing (the production failure)', async () => {
    const r = await post('/tm-nokey/pay/checkout', { item: 'premium-date-pass' }, { origin: 'https://tm-nokey.vibebuild.cc' });
    assert.deepEqual([r.status, await r.json()], [424, { error: 'stripe_key_missing' }]);
});

t('real Stripe test mode: every catalog shape makes a Checkout Session; the webhook records one order', async () => {
    for (const item of CATALOG) {
        const r = await post('/tm-shop/pay/checkout', { item: item.id }, { origin: 'https://tm-shop.vibebuild.cc' });
        const body = await r.json();
        assert.equal(r.status, 200, `${item.id}: ${JSON.stringify(body)}`);
        assert.equal(body.mode, 'test');
        assert.equal(new URL(body.url).hostname, 'checkout.stripe.com');
    }
    // read the newest session back from Stripe: what the creator's buyer would pay
    const list = await (await fetch('https://api.stripe.com/v1/checkout/sessions?limit=3', { headers: { authorization: `Bearer ${KEY}` } })).json();
    const s = list.data.find((x) => x.metadata?.vibe_app === 'tm-shop' && x.metadata?.vibe_item === 'lifetime');
    assert.ok(s, 'the session is in the Stripe account');
    assert.deepEqual([s.livemode, s.amount_total, s.currency, s.mode, s.metadata.vibe_qty], [false, 1500, 'gbp', 'payment', '1']);
    assert.match(s.success_url, /^https:\/\/tm-shop\.vibebuild\.cc\/\?vibe_pay=success&session_id=/);
    process.stdout.write(`# stripe test session ${s.id.slice(0, 12)}…\n`);

    const raw = JSON.stringify({ id: 'evt_local_' + s.id, type: 'checkout.session.completed', data: { object: { ...s, payment_status: 'paid' } } });
    const ts = Math.floor(Date.now() / 1000);
    const sig = `t=${ts},v1=${createHmac('sha256', WH).update(`${ts}.`).update(raw).digest('hex')}`;
    const hook = await post('/tm-shop/pay/webhook', raw, { 'stripe-signature': sig });
    assert.deepEqual(await hook.json(), { received: true, duplicate: false });
    const rows = (await db.pool.query('select item_id, amount_cents::int as amount_cents, currency, status from platform.orders where session_id = $1', [s.id])).rows;
    assert.deepEqual(rows, [{ item_id: 'lifetime', amount_cents: 1500, currency: 'gbp', status: 'paid' }]);
});
