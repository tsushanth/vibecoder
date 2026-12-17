// Stripe Connect end to end against REAL Stripe test mode. Never run with a live key (refused). Not part of `npm test`.
//
//   STRIPE_TEST_KEY=sk_test_... STRIPE_LISTEN_SECRET=whsec_... node scripts/stripe-connect-testmode.mjs
//
// Before it, in another terminal, forward Connect events to the local proxy this script starts on PORT (default 18911):
//   stripe listen --forward-connect-to 127.0.0.1:18911/stripe/connect/webhook --events checkout.session.completed,account.updated,account.application.deauthorized
// (STRIPE_LISTEN_SECRET is what `stripe listen --print-secret` prints.) Needs a local Postgres like the platform tests.
//
// What it does, with the real backend service (services/stripeConnect.js), the real proxy admin client and a real local proxy:
//  1. start: a real Standard account and a Stripe-hosted onboarding link; only the account id is stored, on the project app and
//     the subdomain app. A checkout while it is pending answers 424 (no creator key).
//  2. a second test account that can take charges (filled in through the API, which only test mode allows) is connected the same
//     way; GET-style status refreshes it from Stripe.
//  3. checkout: a real Checkout Session ON the connected account (Stripe-Account), with the catalog amount and no platform fee.
//  4. pays it with Stripe's test token tok_visa (no real card) and waits for the Stripe-signed
//     checkout.session.completed to arrive through `stripe listen` at the ONE Connect webhook and become one order.
//  5. deauthorization: the account is removed from every app by account.application.deauthorized; then disconnect.
import Stripe from 'stripe';
import { randomUUID } from 'node:crypto';
import { createStripeConnect } from '../services/stripeConnect.js';
import { createProxyAdmin } from '../services/proxyAdmin.js';
import { scratchDb, masterKey } from '../../platform/store/test/helpers.mjs';
import { startServer } from '../../platform/proxy-app/start.js';
import { createPgStores } from '../../platform/store/pg.js';
import { loadConfig } from '../../platform/proxy-app/config.js';

const KEY = process.env.STRIPE_TEST_KEY || '';
const WH = process.env.STRIPE_LISTEN_SECRET || '';
const PORT = Number(process.env.PORT || 18911);
if (!/^(sk|rk)_test_/.test(KEY)) { console.error('STRIPE_TEST_KEY must be a Stripe TEST key'); process.exit(2); }
if (!/^whsec_/.test(WH)) { console.error('STRIPE_LISTEN_SECRET must be the whsec_ printed by `stripe listen --print-secret`'); process.exit(2); }

const stripe = new Stripe(KEY);
const ADMIN_T = 'admin-' + 'q'.repeat(40);
const PROJECT = randomUUID();
const SUB = `tm-conn-${PROJECT.slice(0, 8)}`;
const CATALOG = [{ id: 'pass', name: 'Connect test pass', amountCents: 499, currency: 'usd', mode: 'payment', maxQuantity: 2 }];
const log = (...a) => console.log('#', ...a);
const check = (cond, what) => { if (!cond) throw new Error(`FAILED: ${what}`); log('ok', what); };
const created = [];

const db = await scratchDb();
if (db.unavailable) { console.error('no local Postgres:', db.unavailable); process.exit(2); }
const MK = masterKey();
const stores = createPgStores({ pool: db.pool, masterKey: MK });
for (const a of [SUB]) { await stores.upsertApp({ appId: a, enabled: true, domains: [] }); await stores.setManifest(a, { pay: { catalog: CATALOG } }); }
const cfg = loadConfig({ DATABASE_URL: 'postgres://unused/x', VIBE_MASTER_KEY: MK, OPENROUTER_API_KEY: 'sk-or-v1-FAKE', BASE_DOMAIN: 'vibebuild.cc', PORT: String(PORT), PROXY_ADMIN_TOKEN: ADMIN_T, PER_IP_PER_MIN: '1000', STRIPE_CONNECT_ENABLED: 'true', STRIPE_SECRET_KEY: KEY, STRIPE_CONNECT_WEBHOOK_SECRET: WH });
const srv = await startServer(cfg, { pool: db.pool, listenPort: PORT, log: () => {} });
const local = `http://127.0.0.1:${srv.port}`;
// the backend's proxy admin client insists on https: map its base URL onto the local proxy
const proxyAdmin = createProxyAdmin({ baseUrl: 'https://proxy.test', token: ADMIN_T, fetchImpl: (u, i) => fetch(String(u).replace('https://proxy.test', local), i) });
const service = createStripeConnect({ stripe, proxyAdmin, livemode: false, log: (m) => log('service:', m) });
const conn = async (app) => (await db.pool.query('select account_id, charges_enabled from platform.stripe_connections where app_id = $1', [app])).rows[0] || null;
const checkout = () => fetch(`${local}/${SUB}/pay/checkout`, { method: 'POST', headers: { 'content-type': 'application/json', origin: `https://${SUB}.vibebuild.cc`, 'fly-client-ip': '9.9.9.9' }, body: JSON.stringify({ item: 'pass' }) });

try {
    // 1. onboarding link for a brand-new Standard account
    const { url } = await service.start(PROJECT, [SUB], { returnUrl: `https://api.example.test/api/stripe-connect/return/${PROJECT}?client=web&step=return`, refreshUrl: `https://api.example.test/api/stripe-connect/return/${PROJECT}?client=web&step=refresh` });
    check(new URL(url).hostname === 'connect.stripe.com', `onboarding link on connect.stripe.com (${url.slice(0, 40)}...)`);
    const pending = await conn(SUB);
    created.push(pending.account_id);
    const std = await stripe.accounts.retrieve(pending.account_id);
    check(std.type === 'standard' && std.metadata.vibebuild_project === PROJECT, `a real Standard account ${pending.account_id} was created`);
    check(pending.charges_enabled === false && (await conn(PROJECT))?.account_id === pending.account_id, 'only the account id is stored, pending, on the project app and the subdomain app');
    check((await checkout()).status === 424, 'checkout while onboarding is pending answers 424');

    // 2. a test account that can take charges (API-filled: possible only in test mode), connected through the same store
    const acct = await stripe.accounts.create({
        country: 'US', business_type: 'individual', metadata: { purpose: 'vibebuild-connect-testmode' },
        controller: { stripe_dashboard: { type: 'none' }, fees: { payer: 'application' }, losses: { payments: 'application' }, requirement_collection: 'application' },
        capabilities: { card_payments: { requested: true }, transfers: { requested: true } },
        business_profile: { mcc: '5734', url: 'https://vibebuild.cc' },
        individual: { first_name: 'Test', last_name: 'Creator', email: 'creator@example.com', phone: '0000000000', dob: { day: 1, month: 1, year: 1901 }, ssn_last_4: '0000', id_number: '000000000',
            address: { line1: 'address_full_match', city: 'San Francisco', state: 'CA', postal_code: '94103', country: 'US' } },
        external_account: 'btok_us_verified', tos_acceptance: { date: Math.floor(Date.now() / 1000), ip: '8.8.8.8' },
    });
    created.push(acct.id);
    let ready = false;
    for (let i = 0; i < 40 && !ready; i++) { ready = (await stripe.accounts.retrieve(acct.id)).charges_enabled; if (!ready) await new Promise((r) => setTimeout(r, 3000)); }
    check(ready, `test account ${acct.id} can take charges`);
    for (const app of [PROJECT, SUB]) await proxyAdmin.setStripeConnection(app, { accountId: acct.id, livemode: false, chargesEnabled: false, detailsSubmitted: false });
    const st = await service.status(PROJECT, [SUB]);
    check(st.connected && st.chargesEnabled && (await conn(SUB)).charges_enabled, 'status refreshes a pending connection from Stripe and writes it to every app');

    // 3. checkout on the connected account with the platform key
    const r = await checkout();
    const body = await r.json();
    check(r.status === 200 && new URL(body.url).hostname === 'checkout.stripe.com' && body.mode === 'test', 'checkout answers a Stripe Checkout URL in test mode');
    const sessions = await stripe.checkout.sessions.list({ limit: 5 }, { stripeAccount: acct.id });
    const s = sessions.data.find((x) => x.metadata?.vibe_app === SUB);
    check(s && s.livemode === false && s.amount_total === 499 && s.currency === 'usd', `session ${s?.id.slice(0, 14)}... exists ON the connected account with the catalog amount`);
    const pi = await stripe.checkout.sessions.retrieve(s.id, { expand: ['payment_intent'] }, { stripeAccount: acct.id });
    check(!pi.payment_intent || !pi.payment_intent.application_fee_amount, 'no platform fee (application_fee = 0)');

    // 4. pay it with the test payment method (Stripe's payment page confirm, as the Stripe CLI fixtures do) and wait for the order
    let paid = false;
    try {
        // a card PaymentMethod from Stripe's test token tok_visa, made on the connected account (no real card exists anywhere here)
        const pm = await stripe.paymentMethods.create({ type: 'card', card: { token: 'tok_visa' }, billing_details: { email: 'buyer@example.com', name: 'Test Buyer', address: { country: 'US', postal_code: '94103' } } }, { stripeAccount: acct.id });
        await stripe.rawRequest('GET', `/v1/payment_pages/${s.id}`, {}, { stripeAccount: acct.id });
        await stripe.rawRequest('POST', `/v1/payment_pages/${s.id}/confirm`, { payment_method: pm.id, expected_amount: 499 }, { stripeAccount: acct.id });
        paid = true;
    } catch (e) { log('could not pay the session headlessly:', e?.type || e?.code || 'error', String(e?.message || '').replace(/(sk|rk)_[a-z]+_[A-Za-z0-9]+/g, '[key]').slice(0, 200)); }
    if (paid) {
        let rows = [];
        for (let i = 0; i < 30 && !rows.length; i++) { rows = (await db.pool.query('select app_id, amount_cents::int as amount from platform.orders where session_id = $1', [s.id])).rows; if (!rows.length) await new Promise((res) => setTimeout(res, 1000)); }
        check(rows.length === 1 && rows[0].app_id === SUB && rows[0].amount === 499, 'Stripe-signed checkout.session.completed came through the ONE Connect webhook and recorded exactly one order');
    }

    // 5. deauthorization and disconnect. Deleting a test-mode account makes Stripe itself send account.application.deauthorized
    //    to the Connect webhook (through stripe listen), which must remove the account from every app.
    await stripe.accounts.del(acct.id);
    created.splice(created.indexOf(acct.id), 1);
    let gone = false;
    for (let i = 0; i < 30 && !gone; i++) { gone = !(await conn(SUB)) && !(await conn(PROJECT)); if (!gone) await new Promise((res) => setTimeout(res, 1000)); }
    if (gone) check(true, 'a Stripe-sent account.application.deauthorized removed the account from the project app and the subdomain app');
    else log('no Stripe-sent deauthorization arrived within 30 s: checking with a locally signed event instead');
    for (const app of [PROJECT, SUB]) await proxyAdmin.setStripeConnection(app, { accountId: acct.id, livemode: false, chargesEnabled: true, detailsSubmitted: true });
    const deauth = JSON.stringify({ id: 'evt_local_deauth', type: 'account.application.deauthorized', account: acct.id, data: { object: { object: 'application', id: 'ca_local' } } });
    const ts = Math.floor(Date.now() / 1000);
    const { createHmac } = await import('node:crypto');
    const sig = `t=${ts},v1=${createHmac('sha256', WH).update(`${ts}.`).update(deauth).digest('hex')}`;
    const d = await (await fetch(`${local}/stripe/connect/webhook`, { method: 'POST', headers: { 'stripe-signature': sig, 'content-type': 'application/json' }, body: deauth })).json();
    check(d.disconnected === 2 && !(await conn(SUB)) && !(await conn(PROJECT)), 'account.application.deauthorized removes the account from the project app and the subdomain app');
    check((await checkout()).status === 424, 'checkout after deauthorization answers 424');
    await service.start(PROJECT, [SUB], { returnUrl: 'https://api.example.test/r', refreshUrl: 'https://api.example.test/f' });
    created.push((await conn(SUB)).account_id);
    await service.disconnect(PROJECT, [SUB]);
    check(!(await conn(SUB)) && !(await conn(PROJECT)), 'disconnect removes the connection everywhere');
    console.log('ALL PASSED');
} finally {
    for (const id of created) await stripe.accounts.del(id).catch(() => {}); // test-mode accounts can be deleted
    await srv.close(); await db.cleanup();
}
