// Stripe Connect over real HTTP with a real local Postgres and a fake Stripe fetch: checkout on the connected account with the
// platform key, the ONE platform Connect webhook (routing, shared-account noise, deauthorization), the admin connection API, the
// copy to subdomain apps, and the STRIPE_CONNECT_ENABLED switch.
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { scratchDb, masterKey } from '../../store/test/helpers.mjs';
import { startServer } from '../../proxy-app/start.js';
import { createPgStores } from '../../store/pg.js';
import { loadConfig } from '../../proxy-app/config.js';
import { buildCheckoutForm } from '../stripe.js';

const PLATFORM = ['sk', 'test', 'PLATFORMFAKE0123456789'].join('_');
const CREATOR = ['sk', 'test', 'CREATORFAKE0123456789'].join('_');
const CWH = ['whsec', 'connectfixture', '0123'].join('_');
const ADMIN_T = 'admin-' + 'z'.repeat(40);
const CATALOG = [
    { id: 'pro', name: 'Pro plan', amountCents: 1000, currency: 'usd', mode: 'payment', maxQuantity: 3 },
    { id: 'club', name: 'Club', amountCents: 500, currency: 'usd', mode: 'subscription', interval: 'month' },
];
let db, skip, MK, stripe = [], on, off, stores;
const fetchImpl = async (url, init) => {
    const u = String(url);
    if (u.startsWith('https://api.stripe.com/')) {
        stripe.push({ url: u, headers: init.headers, form: Object.fromEntries(new URLSearchParams(init.body)) });
        return new Response(JSON.stringify({ id: 'cs_c1', url: 'https://checkout.stripe.com/c/pay/cs_c1' }), { status: 200 });
    }
    return new Response('{}', { status: 200 });
};
const env = (extra = {}) => ({ DATABASE_URL: 'postgres://unused/x', VIBE_MASTER_KEY: MK, OPENROUTER_API_KEY: 'sk-or-v1-FAKE', BASE_DOMAIN: 'vibebuild.cc', PORT: '8080', PROXY_ADMIN_TOKEN: ADMIN_T, PER_IP_PER_MIN: '1000', STRIPE_SECRET_KEY: PLATFORM, STRIPE_CONNECT_WEBHOOK_SECRET: CWH, ...extra });

before(async () => {
    db = await scratchDb(); if (db.unavailable) { skip = db.unavailable; return; }
    MK = masterKey();
    stores = createPgStores({ pool: db.pool, masterKey: MK });
    for (const a of ['cshop', 'cboth', 'cpend', 'ckey', 'cnone', 'cother', 'proj1', 'sub1', 'sub2']) {
        await stores.upsertApp({ appId: a, enabled: true, domains: [] });
        await stores.setManifest(a, { pay: { catalog: CATALOG } });
    }
    for (const a of ['cboth', 'cpend', 'ckey']) await stores.secretStore.set(a, 'STRIPE_SECRET_KEY', CREATOR);
    const put = (a, accountId, chargesEnabled, livemode = false) => db.pool.query('insert into platform.stripe_connections (app_id, account_id, livemode, charges_enabled, details_submitted) values ($1,$2,$3,$4,$4)', [a, accountId, livemode, chargesEnabled]);
    await put('cshop', 'acct_SHOP1', true); await put('cboth', 'acct_SHOP1', true); await put('cpend', 'acct_PEND1', false); await put('cother', 'acct_OTHER1', true);
    on = await startServer(loadConfig(env({ STRIPE_CONNECT_ENABLED: 'true' })), { pool: db.pool, listenPort: 0, fetchImpl });
    off = await startServer(loadConfig(env()), { pool: db.pool, listenPort: 0, fetchImpl });
});
after(async () => { await on?.close(); await off?.close(); if (db && !db.unavailable) await db.cleanup(); });
const t = (n, f) => test(n, async (c) => { if (skip) return c.skip(skip); stripe.length = 0; await f(c); });
let ipn = 10;
const post = (srv, path, body, headers = {}) => fetch(`http://127.0.0.1:${srv.port}${path}`, { method: 'POST', headers: { 'content-type': 'application/json', 'fly-client-ip': `9.6.${++ipn}.1`, ...headers }, body: typeof body === 'string' ? body : JSON.stringify(body) });
const checkout = (srv, app, item = 'pro') => post(srv, `/${app}/pay/checkout`, { item }, { origin: `https://${app}.vibebuild.cc` });
const sign = (raw, secret = CWH, ts = Math.floor(Date.now() / 1000)) => `t=${ts},v1=${createHmac('sha256', secret).update(`${ts}.`).update(raw).digest('hex')}`;
const hook = (raw, sig = sign(raw), srv = on) => post(srv, '/stripe/connect/webhook', raw, { 'stripe-signature': sig });
const paid = (sid, account, app, over = {}) => JSON.stringify({ id: 'evt_' + sid, type: 'checkout.session.completed', account, data: { object: { id: sid, object: 'checkout.session', payment_status: 'paid', amount_total: 1000, currency: 'usd', metadata: { vibe_app: app, vibe_item: 'pro', vibe_qty: '1' }, ...over } } });
const admin = (method, path, body) => fetch(`http://127.0.0.1:${on.port}${path}`, { method, headers: { authorization: `Bearer ${ADMIN_T}`, 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
const orders = async (sid) => (await db.pool.query('select app_id from platform.orders where session_id = $1', [sid])).rows.map((r) => r.app_id);
const conn = async (app) => (await db.pool.query('select account_id, charges_enabled from platform.stripe_connections where app_id = $1', [app])).rows[0] || null;

t('connected app: the session is created on the connected account with the platform key, no fee', async () => {
    const r = await checkout(on, 'cshop');
    assert.deepEqual([r.status, await r.json()], [200, { url: 'https://checkout.stripe.com/c/pay/cs_c1', mode: 'test' }]);
    assert.equal(stripe.length, 1);
    assert.equal(stripe[0].headers.authorization, `Bearer ${PLATFORM}`);
    assert.equal(stripe[0].headers['stripe-account'], 'acct_SHOP1');
    assert.equal(stripe[0].form['metadata[vibe_app]'], 'cshop');
    assert.ok(!Object.keys(stripe[0].form).some((k) => k.includes('application_fee')));
});

t('Connect wins over a stored creator key; a pending connection falls back to the creator key; neither gives 424', async () => {
    await checkout(on, 'cboth');
    assert.equal(stripe.at(-1).headers['stripe-account'], 'acct_SHOP1');
    await checkout(on, 'cpend');
    assert.deepEqual([stripe.at(-1).headers.authorization, stripe.at(-1).headers['stripe-account']], [`Bearer ${CREATOR}`, undefined]);
    await checkout(on, 'ckey');
    assert.equal(stripe.at(-1).headers.authorization, `Bearer ${CREATOR}`);
    const n = stripe.length;
    const r = await checkout(on, 'cnone');
    assert.deepEqual([r.status, await r.json()], [424, { error: 'stripe_key_missing' }]);
    assert.equal(stripe.length, n);
});

t('a test-mode connection is not used with a live platform key', async () => {
    const live = await startServer(loadConfig(env({ STRIPE_CONNECT_ENABLED: 'true', STRIPE_SECRET_KEY: ['sk', 'live', 'PLATFORMFAKE0123456789'].join('_') })), { pool: db.pool, listenPort: 0, fetchImpl });
    try {
        const r = await checkout(live, 'cshop');
        assert.equal(r.status, 424);
        await checkout(live, 'cboth');
        assert.equal(stripe.at(-1).headers.authorization, `Bearer ${CREATOR}`);
    } finally { await live.close(); }
});

t('switched off: connections are ignored at checkout and the Connect webhook route does not exist', async () => {
    const r = await checkout(off, 'cshop');
    assert.equal(r.status, 424);
    await checkout(off, 'cboth');
    assert.deepEqual([stripe.at(-1).headers.authorization, stripe.at(-1).headers['stripe-account']], [`Bearer ${CREATOR}`, undefined]);
    assert.equal((await hook(paid('cs_off', 'acct_SHOP1', 'cshop'), undefined, off)).status, 404);
    assert.equal(loadConfig(env({ STRIPE_CONNECT_ENABLED: 'true', STRIPE_SECRET_KEY: '' })).stripeConnect.enabled, false);
});

t('platform fee setting: 0 sends nothing; above 0 adds the Connect fee fields', () => {
    const base = { quantity: 2, successUrl: 'https://a/s', cancelUrl: 'https://a/c', appId: 'a' };
    const none = new URLSearchParams(buildCheckoutForm({ item: CATALOG[0], ...base }));
    assert.ok(![...none.keys()].some((k) => k.includes('application_fee')));
    assert.equal(new URLSearchParams(buildCheckoutForm({ item: CATALOG[0], ...base, feeBps: 250 })).get('payment_intent_data[application_fee_amount]'), '50');
    assert.equal(new URLSearchParams(buildCheckoutForm({ item: CATALOG[1], ...base, quantity: 1, feeBps: 250 })).get('subscription_data[application_fee_percent]'), '2.5');
    assert.equal(loadConfig(env({ STRIPE_CONNECT_FEE_BPS: '250' })).stripeConnect.feeBps, 250);
    assert.throws(() => loadConfig(env({ STRIPE_CONNECT_FEE_BPS: '5000' })), /STRIPE_CONNECT_FEE_BPS/);
});

t('webhook: a paid session from the app\'s connected account becomes one order; a replay is a duplicate', async () => {
    const raw = paid('cs_conn_1', 'acct_SHOP1', 'cshop');
    assert.deepEqual(await (await hook(raw)).json(), { received: true, duplicate: false });
    assert.deepEqual(await (await hook(raw)).json(), { received: true, duplicate: true });
    assert.deepEqual(await orders('cs_conn_1'), ['cshop']);
});

t('webhook: bad or missing signatures are 400 and write nothing', async () => {
    const raw = paid('cs_conn_bad', 'acct_SHOP1', 'cshop');
    assert.equal((await hook(raw, sign(raw, CWH + 'x'))).status, 400);
    assert.equal((await post(on, '/stripe/connect/webhook', raw)).status, 400);
    assert.equal((await hook(raw, sign(raw, CWH, Math.floor(Date.now() / 1000) - 3600))).status, 400);
    assert.deepEqual(await orders('cs_conn_bad'), []);
});

t('webhook: shared-account noise is acknowledged and ignored (no account, unknown account, wrong account, no vibe metadata, other types)', async () => {
    const cases = [
        paid('cs_n1', undefined, 'cshop'),                     // the shared platform account's own event (not Connect)
        paid('cs_n2', 'acct_STRANGER', 'cshop'),               // another product's connected account
        paid('cs_n3', 'acct_OTHER1', 'cshop'),                 // a VibeBuild account, but not the one cshop is connected to
        paid('cs_n4', 'acct_SHOP1', 'cshop', { metadata: {} }),// not a session VibeBuild created
        paid('cs_n5', 'acct_SHOP1', 'cshop', { payment_status: 'unpaid' }),
        paid('cs_n6', 'acct_SHOP1', 'nosuchapp'),
        JSON.stringify({ id: 'evt_x', type: 'invoice.paid', account: 'acct_SHOP1', data: { object: {} } }),
    ];
    for (const raw of cases) {
        const r = await hook(raw);
        assert.equal(r.status, 200);
        assert.equal((await r.json()).ignored, true, raw.slice(0, 80));
    }
    for (const s of ['cs_n1', 'cs_n2', 'cs_n3', 'cs_n4', 'cs_n5', 'cs_n6']) assert.deepEqual(await orders(s), []);
});

t('webhook: account.updated sets the status on every app of that account; an unknown account is ignored', async () => {
    const raw = JSON.stringify({ id: 'evt_u', type: 'account.updated', account: 'acct_PEND1', data: { object: { id: 'acct_PEND1', object: 'account', charges_enabled: true, details_submitted: true } } });
    assert.deepEqual(await (await hook(raw)).json(), { received: true, updated: 1 });
    assert.equal((await conn('cpend')).charges_enabled, true);
    const stranger = JSON.stringify({ id: 'evt_u2', type: 'account.updated', account: 'acct_STRANGER', data: { object: { id: 'acct_STRANGER', charges_enabled: true } } });
    assert.equal((await (await hook(stranger)).json()).ignored, true);
});

t('webhook: account.application.deauthorized removes that account from every app and leaves others alone', async () => {
    const raw = JSON.stringify({ id: 'evt_d', type: 'account.application.deauthorized', account: 'acct_SHOP1', data: { object: { id: 'ca_x', object: 'application' } } });
    assert.deepEqual(await (await hook(raw)).json(), { received: true, disconnected: 2 });
    assert.equal(await conn('cshop'), null);
    assert.equal(await conn('cboth'), null);
    assert.ok(await conn('cother'));
    // after it, checkout is back on the creator key (cboth) or refused (cshop), and late events for the account are ignored
    assert.equal((await checkout(on, 'cshop')).status, 424);
    assert.equal((await (await hook(paid('cs_late', 'acct_SHOP1', 'cshop'))).json()).ignored, true);
    const again = await hook(raw);
    assert.equal((await again.json()).ignored, true);
});

t('admin: put, get and delete a connection, with validation and auth', async () => {
    assert.equal((await admin('PUT', '/admin/apps/proj1/stripe-connection', { accountId: 'acct_NEW1', livemode: false })).status, 204);
    assert.deepEqual(await (await admin('GET', '/admin/apps/proj1/stripe-connection')).json(), { connection: { accountId: 'acct_NEW1', livemode: false, chargesEnabled: false, detailsSubmitted: false } });
    for (const bad of [{ accountId: 'nope', livemode: false }, { accountId: 'acct_X' }, { accountId: 'acct_X', livemode: false, chargesEnabled: 'yes' }]) {
        assert.equal((await admin('PUT', '/admin/apps/proj1/stripe-connection', bad)).status, 400);
    }
    assert.equal((await admin('PUT', '/admin/apps/ghost9/stripe-connection', { accountId: 'acct_X', livemode: false })).status, 404);
    const unauth = await fetch(`http://127.0.0.1:${on.port}/admin/apps/proj1/stripe-connection`, { headers: { authorization: 'Bearer wrong' } });
    assert.equal(unauth.status, 401);
    assert.equal((await admin('DELETE', '/admin/apps/sub2/stripe-connection')).status, 204);
});

t('copy-secrets also copies the connection to a subdomain app, and replace removes a previous owner\'s', async () => {
    await admin('PUT', '/admin/apps/proj1/stripe-connection', { accountId: 'acct_NEW1', livemode: false, chargesEnabled: true, detailsSubmitted: true });
    assert.equal((await admin('POST', '/admin/apps/sub1/copy-secrets', { from: 'proj1', replace: true })).status, 200);
    assert.deepEqual(await conn('sub1'), { account_id: 'acct_NEW1', charges_enabled: true });
    await admin('PUT', '/admin/apps/sub2/stripe-connection', { accountId: 'acct_PREV', livemode: false });
    await admin('POST', '/admin/apps/sub2/copy-secrets', { from: 'cnone', replace: true });
    assert.equal(await conn('sub2'), null);
    await admin('DELETE', '/admin/apps/proj1/stripe-connection');
    assert.equal(await conn('proj1'), null);
});
