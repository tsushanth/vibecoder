// vibe.pay.confirm on Stripe Connect against REAL Stripe test mode. Never run with a live key (refused). Not part of `npm test`.
//
//   STRIPE_TEST_KEY=sk_test_... node scripts/pay-confirm-testmode.mjs
//
// Needs a local Postgres like the platform tests. No `stripe listen`: confirm itself records the order (B2), so the webhook is not needed.
// What it does, with a real local proxy and the real publishing-server check (deploy-server/payReturn.js):
//  1. an API-filled test connected account that can take charges, connected to a test app (only the account id is stored)
//  2. a real Checkout Session on that account through the proxy's checkout; before payment confirm says "pending"
//  3. tampered URLs: a made-up session id, a real one from another app, a malformed one: never paid; the publishing-server check
//     redirects a typed ?vibe_pay=success to the plain page
//  4. pays it with Stripe's test token tok_visa (no real card anywhere); confirm: paid, recorded once, single use (claim), peek
//  5. refunds it in test mode: confirm turns to "refunded"; the publishing-server check stops serving the success page
//  6. deletes the test account
import Stripe from 'stripe';
import { scratchDb, masterKey } from '../../platform/store/test/helpers.mjs';
import { startServer } from '../../platform/proxy-app/start.js';
import { createPgStores } from '../../platform/store/pg.js';
import { loadConfig } from '../../platform/proxy-app/config.js';
import { createPayReturnCheck } from '../../deploy-server/payReturn.js';

const KEY = process.env.STRIPE_TEST_KEY || '';
const PORT = Number(process.env.PORT || 18912);
if (!/^(sk|rk)_test_/.test(KEY)) { console.error('STRIPE_TEST_KEY must be a Stripe TEST key'); process.exit(2); }

const stripe = new Stripe(KEY);
const APP = `tm-confirm-${Date.now().toString(36)}`, OTHER = `${APP}-b`;
const CATALOG = [{ id: 'pass', name: 'Confirm test pass', amountCents: 499, currency: 'usd', mode: 'payment', maxQuantity: 1 }];
const log = (...a) => console.log('#', ...a);
const check = (cond, what) => { if (!cond) throw new Error(`FAILED: ${what}`); log('ok', what); };
const created = [];

const db = await scratchDb();
if (db.unavailable) { console.error('no local Postgres:', db.unavailable); process.exit(2); }
const MK = masterKey();
const stores = createPgStores({ pool: db.pool, masterKey: MK });
for (const a of [APP, OTHER]) { await stores.upsertApp({ appId: a, enabled: true, domains: [] }); await stores.setManifest(a, { pay: { catalog: CATALOG } }); }
const cfg = loadConfig({ DATABASE_URL: 'postgres://unused/x', VIBE_MASTER_KEY: MK, OPENROUTER_API_KEY: 'sk-or-v1-FAKE', BASE_DOMAIN: 'vibebuild.cc', PORT: String(PORT), PROXY_ADMIN_TOKEN: 'admin-' + 'q'.repeat(40), PER_IP_PER_MIN: '1000', STRIPE_CONNECT_ENABLED: 'true', STRIPE_SECRET_KEY: KEY, STRIPE_CONNECT_WEBHOOK_SECRET: 'whsec_unused_here', PAY_STATE_CACHE_MS: '0' });
const srv = await startServer(cfg, { pool: db.pool, listenPort: PORT, log: () => {} });
const local = `http://127.0.0.1:${srv.port}`;
const post = async (app, op, body, ip = '9.9.9.9') => { const r = await fetch(`${local}/${app}/pay/${op}`, { method: 'POST', headers: { 'content-type': 'application/json', origin: `https://${app}.vibebuild.cc`, 'fly-client-ip': ip }, body: JSON.stringify(body) }); return { status: r.status, json: await r.json().catch(() => null) }; };
const returnCheck = createPayReturnCheck({ enabled: true, proxyBase: local });
const visit = async (app, url) => { const u = new URL(url, 'http://x'); const res = { redirected: null, setHeader() {}, redirect(c, to) { res.redirected = to; } }; const done = await returnCheck({ method: 'GET', path: u.pathname, originalUrl: url, query: Object.fromEntries(u.searchParams) }, res, app); return done ? `redirect ${res.redirected}` : 'served'; };
const orders = async (sid) => (await db.pool.query('select app_id, amount_cents::int as amount from platform.orders where session_id = $1', [sid])).rows;

try {
    // 1. a test connected account that can take charges
    const acct = await stripe.accounts.create({
        country: 'US', business_type: 'individual', metadata: { purpose: 'vibebuild-pay-confirm-testmode' },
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
    for (const a of [APP, OTHER]) await db.pool.query('insert into platform.stripe_connections (app_id, account_id, livemode, charges_enabled, details_submitted) values ($1, $2, false, true, true)', [a, acct.id]);

    // 2. checkout through the proxy, then confirm before paying
    const co = await post(APP, 'checkout', { item: 'pass' });
    check(co.status === 200 && new URL(co.json.url).hostname === 'checkout.stripe.com' && co.json.mode === 'test', 'checkout answers a real test-mode Checkout URL on the connected account');
    const s = (await stripe.checkout.sessions.list({ limit: 5 }, { stripeAccount: acct.id })).data.find((x) => x.metadata?.vibe_app === APP);
    check(s && s.amount_total === 499, `session ${s.id.slice(0, 16)}... exists on the connected account`);
    const before = await post(APP, 'confirm', { sessionId: s.id });
    check(before.status === 200 && before.json.paid === false && before.json.state === 'pending', 'confirm before payment: pending, not paid');
    check((await visit(APP, `/?vibe_pay=success&session_id=${s.id}`)).startsWith('redirect /'), 'publishing-server check: success URL of an UNPAID real session is redirected to the plain page');

    // 3. tampered URLs
    const forged = `cs_test_${'a1B2'.repeat(15)}`;
    const f1 = await post(APP, 'confirm', { sessionId: forged });
    check(f1.status === 200 && f1.json.paid === false && f1.json.state === 'unknown', 'TAMPERED: a made-up session id is unknown, never paid');
    check((await post(APP, 'confirm', { sessionId: 'cs_<script>' })).status === 400, 'TAMPERED: a malformed id is refused (400)');
    check((await visit(APP, `/thanks?vibe_pay=success&session_id=${forged}&x=1`)) === 'redirect /thanks?x=1', 'TAMPERED: a typed ?vibe_pay=success with a made-up id is redirected, other parameters kept');
    check((await visit(APP, '/?vibe_pay=success')) === 'redirect /', 'TAMPERED: ?vibe_pay=success with no session id is redirected');

    // 4. pay with Stripe's test token, then confirm
    const pm = await stripe.paymentMethods.create({ type: 'card', card: { token: 'tok_visa' }, billing_details: { email: 'buyer@example.com', name: 'Test Buyer', address: { country: 'US', postal_code: '94103' } } }, { stripeAccount: acct.id });
    await stripe.rawRequest('GET', `/v1/payment_pages/${s.id}`, {}, { stripeAccount: acct.id });
    await stripe.rawRequest('POST', `/v1/payment_pages/${s.id}/confirm`, { payment_method: pm.id, expected_amount: 499 }, { stripeAccount: acct.id });
    let first;
    for (let i = 0; i < 20; i++) { first = await post(APP, 'confirm', { sessionId: s.id }); if (first.json?.state !== 'pending') break; await new Promise((r) => setTimeout(r, 1500)); }
    check(first.json.paid === true && first.json.fresh === true && typeof first.json.claim === 'string' && first.json.order.amountCents === 499, 'confirm after payment: paid, first time, with a claim, catalog amount');
    check((await orders(s.id)).length === 1, 'confirm recorded exactly one order without the webhook (B2)');
    const other = await post(APP, 'confirm', { sessionId: s.id }, '7.7.7.7');
    check(other.json.paid === false && other.json.state === 'already_confirmed', 'single use: another browser without the claim gets already_confirmed');
    const again = await post(APP, 'confirm', { sessionId: s.id, claim: first.json.claim });
    check(again.json.paid === true && again.json.fresh === false && !again.json.claim, 'the first browser with its claim is still paid (not first time)');
    const cross = await post(OTHER, 'confirm', { sessionId: s.id });
    check(cross.json.paid === false && cross.json.state === 'unknown', "TAMPERED: the real paid session id used on ANOTHER app is unknown");
    const peek = await post(APP, 'confirm', { sessionId: s.id, peek: true });
    check(peek.json.paid === true && !peek.json.claim && !peek.json.order, 'peek: paid, with no claim and no order');
    check((await visit(APP, `/?vibe_pay=success&session_id=${s.id}`)) === 'served', 'publishing-server check: the real paid return is served unchanged');

    // 5. refund in test mode
    const full = await stripe.checkout.sessions.retrieve(s.id, {}, { stripeAccount: acct.id });
    await stripe.refunds.create({ payment_intent: full.payment_intent }, { stripeAccount: acct.id });
    const ref = await post(APP, 'confirm', { sessionId: s.id, claim: first.json.claim });
    check(ref.json.paid === false && ref.json.state === 'refunded', 'after a refund confirm says refunded, not paid');
    check((await visit(APP, `/?vibe_pay=success&session_id=${s.id}`)) === 'redirect /', 'publishing-server check: a refunded session no longer gets the success page');
    console.log('ALL PASSED');
} finally {
    for (const id of created) await stripe.accounts.del(id).catch(() => {});
    await srv.close(); await db.cleanup();
}
