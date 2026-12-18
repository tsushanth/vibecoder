// confirm on Stripe Connect: the session is looked up ON the app's connected account with the platform key, must be paid, for this app,
// at the catalog amount, and is single use. Service level: in-memory counters and orders, a stand-in for Stripe that answers per account
// exactly as Stripe does (a session of another account is a 404). Stripe TEST mode ids only; no network, no real key.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createPayService } from '../service.js';
import { createPayHttp } from '../http.js';
import { createLimiter, memoryStore } from '../../vibe-proxy/limits.js';

const PLATFORM = ['sk', 'test', 'PLATFORMFIXTURE0123456789'].join('_');
const CREATOR = ['sk', 'test', 'CREATORFIXTURE0123456789'].join('_');
const ACCT = 'acct_1TESTCREATORA', OTHER = 'acct_1TESTCREATORB';
const CATALOG = [
    { id: 'pro', name: 'Pro plan', amountCents: 1999, currency: 'usd', mode: 'payment', maxQuantity: 3 },
    { id: 'club', name: 'Club', amountCents: 900, currency: 'usd', mode: 'subscription', interval: 'month' },
];
const appOf = () => ({ enabled: true, domains: [], manifest: { pay: { catalog: CATALOG } } });
let n = 0;
const sid = (mode = 'test') => `cs_${mode}_${String(++n).padStart(6, '0')}${'Q'.repeat(24)}`;

function boot({ connection = { accountId: ACCT, livemode: false, chargesEnabled: true, detailsSubmitted: true }, creatorKey = null, users = {}, noExpandPermission = false } = {}) {
    const store = memoryStore({ now: () => Date.now() });
    const limiter = createLimiter({ store, perIpPerMin: 1e9, perAppPerMin: 1e9, dailyCalls: 1e9 });
    const secretStore = { get: async (appId, name) => (name === 'STRIPE_SECRET_KEY' ? creatorKey : undefined) };
    const byAccount = new Map(); // account ('' = the creator key's own account) -> Map(id -> session)
    const gets = [];
    const put = (account, s) => { if (!byAccount.has(account)) byAccount.set(account, new Map()); byAccount.get(account).set(s.id, s); return s.id; };
    const fetchImpl = async (url, init) => {
        const h = init.headers || {};
        const account = h['stripe-account'] || '';
        if (init.method === 'POST') {
            const f = Object.fromEntries(new URLSearchParams(init.body));
            const id = sid();
            put(account, { id, object: 'checkout.session', status: 'open', payment_status: 'unpaid', mode: f.mode, amount_total: Number(f['line_items[0][price_data][unit_amount]']) * Number(f['line_items[0][quantity]']), currency: f['line_items[0][price_data][currency]'], client_reference_id: f.client_reference_id ?? null, metadata: { vibe_app: f['metadata[vibe_app]'], vibe_item: f['metadata[vibe_item]'], vibe_qty: f['metadata[vibe_qty]'] } });
            return new Response(JSON.stringify({ id, url: `https://checkout.stripe.com/c/pay/${id}` }), { status: 200 });
        }
        const id = decodeURIComponent(new URL(String(url)).pathname.split('/').pop());
        gets.push({ id, account, key: h.authorization, expand: String(url).includes('expand') });
        if (noExpandPermission && String(url).includes('expand')) return new Response('{"error":{"type":"invalid_request_error"}}', { status: 403 });
        const s = byAccount.get(account)?.get(id);
        if (!s) return new Response('{"error":{"code":"resource_missing"}}', { status: 404 });
        const paid = s.payment_status === 'paid';
        const full = { ...s };
        if (s.mode === 'subscription') full.subscription = paid ? { object: 'subscription', status: s.subStatus || 'active' } : null;
        else full.payment_intent = paid ? { object: 'payment_intent', latest_charge: { object: 'charge', amount: s.amount_total, amount_refunded: 0, refunded: false, disputed: false } } : null;
        return new Response(JSON.stringify(full), { status: 200 });
    };
    const orders = [];
    const orderStore = {
        async record(r) { if (orders.some((x) => x.appId === r.appId && x.sessionId === r.sessionId)) return { created: false }; orders.push({ ...r }); return { created: true }; },
        async getBySession({ appId, sessionId }) { const o = orders.find((x) => x.appId === appId && x.sessionId === sessionId); return o ? { ...o } : null; },
        async claim({ appId, sessionId, claimHash }) { const o = orders.find((x) => x.appId === appId && x.sessionId === sessionId); if (!o || o.claimHash) return false; o.claimHash = claimHash; return true; },
        async listForUser({ appId, userId }) { return orders.filter((o) => o.appId === appId && o.clientReferenceId === userId).map((o) => ({ sessionId: o.sessionId, itemId: o.itemId })); },
    };
    const auth = { verifySession: async ({ token }) => (users[token] ? { ok: true, user: users[token] } : { ok: false }) };
    const connectStore = { get: async () => connection };
    const svc = createPayService({ secretStore, limiter, limiterStore: store, orderStore, auth, fetchImpl, baseDomain: 'vibebuild.cc', limits: { stateCacheMs: 0 },
        connect: connection ? { enabled: true, platformKey: PLATFORM, feeBps: 0, store: connectStore } : null });
    const confirm = (sessionId, extra = {}, { bearer, appId = 'shop', ip = '1.1.1.1' } = {}) => svc.confirm({ appId, app: appOf(), ip, bearer, body: { sessionId, ...extra } });
    const paidSession = (over = {}, account = ACCT) => put(account, { id: sid(over.livemode ? 'live' : 'test'), object: 'checkout.session', status: 'complete', payment_status: 'paid', mode: 'payment', amount_total: 1999, currency: 'usd', client_reference_id: null, metadata: { vibe_app: 'shop', vibe_item: 'pro', vibe_qty: '1' }, ...over });
    return { svc, confirm, paidSession, put, gets, orders, byAccount };
}

test('Connect: a paid session is looked up ON the connected account with the platform key, recorded once (B2), and confirmed', async () => {
    const { confirm, paidSession, gets, orders } = boot();
    const id = paidSession();
    const r = await confirm(id);
    assert.equal(r.status, 200);
    assert.equal(r.body.paid, true); assert.equal(r.body.state, 'paid'); assert.equal(r.body.fresh, true);
    assert.match(r.body.claim, /^[A-Za-z0-9_-]{32}$/);
    assert.deepEqual(r.body.order, { itemId: 'pro', quantity: 1, amountCents: 1999, currency: 'usd', status: 'paid' });
    assert.deepEqual(gets.map((g) => [g.account, g.key]), [[ACCT, `Bearer ${PLATFORM}`]]);
    assert.equal(orders.length, 1, 'the order the webhook had not written yet is recorded');
});

test('tampered URL: a hand-typed session id, one from another creator\'s account and one made for another app are never paid and record nothing', async () => {
    const { confirm, paidSession, orders } = boot();
    const typed = await confirm('cs_test_' + 'a'.repeat(40));
    assert.deepEqual([typed.status, typed.body], [200, { paid: false, state: 'unknown' }]);
    // a real paid session, but on ANOTHER creator's connected account: Stripe does not show it through this app's account
    const foreign = paidSession({}, OTHER);
    assert.deepEqual((await confirm(foreign)).body, { paid: false, state: 'unknown' });
    // on this account, but created for another app (metadata vibe_app)
    const otherApp = paidSession({ metadata: { vibe_app: 'shop2', vibe_item: 'pro', vibe_qty: '1' } });
    assert.deepEqual((await confirm(otherApp)).body, { paid: false, state: 'unknown' });
    assert.equal(orders.length, 0);
    // malformed ids are refused before anything is counted or asked
    for (const bad of ['', 'success', 'cs_x', 'pi_123456789', 'cs_test_<script>', 42, null]) assert.equal((await confirm(bad)).status, 400);
});

test('amount and item must match the catalog: a cheaper session, an unknown item, too many, or the wrong mode is "mismatch" and is not recorded', async () => {
    const { confirm, paidSession, orders } = boot();
    const cheap = paidSession({ amount_total: 100 });
    assert.deepEqual((await confirm(cheap)).body, { paid: false, state: 'mismatch' });
    const unknown = paidSession({ metadata: { vibe_app: 'shop', vibe_item: 'gold', vibe_qty: '1' } });
    assert.deepEqual((await confirm(unknown)).body, { paid: false, state: 'mismatch' });
    const tooMany = paidSession({ amount_total: 1999 * 5, metadata: { vibe_app: 'shop', vibe_item: 'pro', vibe_qty: '5' } });
    assert.deepEqual((await confirm(tooMany)).body, { paid: false, state: 'mismatch' });
    const currency = paidSession({ currency: 'eur' });
    assert.deepEqual((await confirm(currency)).body, { paid: false, state: 'mismatch' });
    const mode = paidSession({ mode: 'subscription', subscription: null, metadata: { vibe_app: 'shop', vibe_item: 'pro', vibe_qty: '1' } });
    assert.equal((await confirm(mode)).body.paid, false);
    const three = paidSession({ amount_total: 1999 * 3, metadata: { vibe_app: 'shop', vibe_item: 'pro', vibe_qty: '3' } });
    // another client: this one has used its 5 lookups of ids the app never issued this hour (B7)
    assert.equal((await confirm(three, {}, { ip: '2.2.2.2' })).body.paid, true, 'the catalog amount times an allowed quantity is fine');
    assert.equal(orders.length, 1);
});

test('single use: the first browser gets a claim; that browser again is paid (fresh false); another browser is "already_confirmed"', async () => {
    const { confirm, paidSession } = boot();
    const id = paidSession();
    const first = await confirm(id);
    assert.equal(first.body.fresh, true);
    const again = await confirm(id, { claim: first.body.claim });
    assert.deepEqual([again.body.paid, again.body.fresh, again.body.claim], [true, false, undefined]);
    const other = await confirm(id);
    assert.deepEqual(other.body, { paid: false, state: 'already_confirmed' }, 'a copied success URL unlocks nothing elsewhere');
    const forged = await confirm(id, { claim: 'A'.repeat(32) });
    assert.deepEqual(forged.body, { paid: false, state: 'already_confirmed' }, 'a made-up claim is not the claim');
    assert.equal((await confirm(id, { claim: 'short' })).body.state, 'already_confirmed');
});

test('single use, signed-in buyer: the buyer is paid on any device without a claim; another signed-in person is refused', async () => {
    const { confirm, paidSession } = boot({ users: { tokA: { id: 'user-a', email: 'a@x.test' }, tokB: { id: 'user-b', email: 'b@x.test' } } });
    const id = paidSession({ client_reference_id: 'user-a' });
    assert.equal((await confirm(id, {}, { bearer: 'tokA' })).body.fresh, true);
    const later = await confirm(id, {}, { bearer: 'tokA' });
    assert.deepEqual([later.body.paid, later.body.fresh], [true, false]);
    assert.deepEqual([(await confirm(id, {}, { bearer: 'tokB' })).status], [403]);
    assert.deepEqual([(await confirm(id)).status], [401], 'signed out: sign in to see a signed-in purchase');
});

test('peek (the publishing server checking a success URL): only paid and state, never a claim or the order, and it does not use the purchase up', async () => {
    const { confirm, paidSession } = boot({ users: { tokA: { id: 'user-a', email: 'a@x.test' } } });
    const id = paidSession({ client_reference_id: 'user-a' });
    assert.deepEqual((await confirm(id, { peek: true })).body, { paid: true, state: 'paid' }, 'a signed-in buyer\'s success page is not stripped by a signed-out peek');
    assert.deepEqual((await confirm('cs_test_' + 'z'.repeat(40), { peek: true })).body, { paid: false, state: 'unknown' });
    const anon = paidSession();
    await confirm(anon, { peek: true });
    assert.equal((await confirm(anon)).body.fresh, true, 'the buyer still gets the first confirm after a peek');
});

test('B6: a live session id on a test-mode connection (or the reverse) is unknown and costs no Stripe call', async () => {
    const { confirm, paidSession, gets } = boot();
    const live = paidSession({ livemode: true });
    assert.deepEqual((await confirm(live)).body, { paid: false, state: 'unknown' });
    assert.equal(gets.length, 0);
});

test('a session made with the creator\'s own key before the creator connected is still found (Connect first, then the creator key)', async () => {
    const { confirm, paidSession, gets } = boot({ creatorKey: CREATOR });
    const id = paidSession({}, '');
    assert.equal((await confirm(id)).body.paid, true);
    assert.deepEqual(gets.map((g) => [g.account, g.key]), [[ACCT, `Bearer ${PLATFORM}`], ['', `Bearer ${CREATOR}`]]);
});

test('no Connect account and no creator key: nothing can be vouched for, no Stripe call', async () => {
    const { confirm, gets } = boot({ connection: null });
    assert.deepEqual((await confirm('cs_test_' + 'n'.repeat(40))).body, { paid: false, state: 'unknown' });
    assert.equal(gets.length, 0);
});

test('a subscription confirms only while active: a cancelled one is not paid', async () => {
    const { confirm, put } = boot();
    const base = { object: 'checkout.session', status: 'complete', payment_status: 'paid', mode: 'subscription', amount_total: 900, currency: 'usd', metadata: { vibe_app: 'shop', vibe_item: 'club', vibe_qty: '1' } };
    const ok = put(ACCT, { ...base, id: sid() });
    assert.equal((await confirm(ok)).body.paid, true);
    const gone = put(ACCT, { ...base, id: sid(), subStatus: 'canceled' });
    assert.deepEqual((await confirm(gone)).body, { paid: false, state: 'cancelled' });
});

test('checkout on Connect marks the session as issued, so its confirm uses the issued budget; a checkout + payment confirms end to end', async () => {
    const { svc, confirm, byAccount } = boot();
    const r = await svc.checkout({ appId: 'shop', app: appOf(), ip: '1.1.1.1', body: { item: 'pro', quantity: 2, strictSession: true } });
    assert.equal(r.status, 200);
    const id = /(cs_test_[A-Za-z0-9]+)/.exec(r.body.url)[1];
    assert.ok(byAccount.get(ACCT).has(id), 'created on the connected account');
    assert.deepEqual((await confirm(id, { waitMs: 0 })).body, { paid: false, state: 'pending' }, 'not paid yet');
    Object.assign(byAccount.get(ACCT).get(id), { status: 'complete', payment_status: 'paid' });
    const c = await confirm(id);
    assert.deepEqual([c.body.paid, c.body.order.quantity, c.body.order.amountCents], [true, 2, 3998]);
});

test('over HTTP: an origin that is not the app is refused, and confirm is a POST-only JSON route', async () => {
    const { svc } = boot();
    const http = createPayHttp({ service: svc, appStore: { get: async () => appOf() }, baseDomain: 'vibebuild.cc' });
    const req = (method, origin, body = '{"sessionId":"cs_test_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"}') => {
        const chunks = [Buffer.from(body)];
        return { method, headers: { ...(origin ? { origin } : {}), 'content-length': String(body.length) }, [Symbol.asyncIterator]: async function* () { yield* chunks; } };
    };
    assert.equal((await http.handle({ op: 'confirm', appId: 'shop', req: req('POST', 'https://evil.example'), ip: '1.1.1.1' })).status, 403);
    assert.equal((await http.handle({ op: 'confirm', appId: 'shop', req: req('GET', 'https://shop.vibebuild.cc'), ip: '1.1.1.1' })).status, 405);
    const ok = await http.handle({ op: 'confirm', appId: 'shop', req: req('POST', 'https://shop.vibebuild.cc'), ip: '1.1.1.1' });
    assert.deepEqual([ok.status, ok.body, ok.headers['access-control-allow-origin']], [200, { paid: false, state: 'unknown' }, 'https://shop.vibebuild.cc']);
});

test('a restricted key that may read Checkout Sessions but not their PaymentIntent: confirm asks again without expansions and still proves payment; forged ids stay unknown', async () => {
    const { confirm, paidSession, put, gets, orders } = boot({ noExpandPermission: true });
    const id = paidSession();
    const r = await confirm(id);
    assert.equal(r.body.paid, true); assert.equal(r.body.fresh, true); assert.equal(orders.length, 1);
    assert.deepEqual(gets.slice(-2).map((g) => g.expand), [true, false]);
    const unpaid = put(ACCT, { id: sid(), object: 'checkout.session', status: 'open', payment_status: 'unpaid', mode: 'payment', amount_total: 1999, currency: 'usd', metadata: { vibe_app: 'shop', vibe_item: 'pro', vibe_qty: '1' } });
    assert.deepEqual((await confirm(unpaid)).body, { paid: false, state: 'pending' });
    assert.deepEqual((await confirm(sid())).body, { paid: false, state: 'unknown' });
    const cheap = paidSession({ amount_total: 100 });
    assert.deepEqual((await confirm(cheap)).body, { paid: false, state: 'mismatch' });
});
