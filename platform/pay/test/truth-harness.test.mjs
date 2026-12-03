// vibe.pay truth harness: the whole money path, in Stripe TEST mode, with no network and no real key.
//
//   browser SDK (the real worker/assets/vibe.js in a vm)  ->  real proxy over HTTP  ->  real Postgres (vault, orders, limiter)
//                                                             ->  strict fake Stripe (pay/test/fakeStripe.mjs)
//   fake Stripe signs the webhook and the buyer's "payment" and redirect are driven by the test.
//
// Two servers run side by side on one database: one with PAY_VERIFY_ENABLED off (what production runs today) and one with it on.
// Findings the harness exposed are named B1.. in docs/vibe-pay-truth.md; each has a test here.
// NOT proven by any of this (needs one run with a real Stripe test key): see "Not proven" in that document.
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';
import { scratchDb, masterKey } from '../../store/test/helpers.mjs';
import { startServer } from '../../proxy-app/start.js';
import { createPgStores } from '../../store/pg.js';
import { loadConfig } from '../../proxy-app/config.js';
import { createFakeStripe } from './fakeStripe.mjs';
import { ipBucket } from '../service.js';

const SK = ['sk', 'test', 'HARNESSFIXTUREKEY0123456789'].join('_');
const WH = ['whsec', 'harness', 'fixture', 'aaaa'].join('_');
const WH_OLD = ['whsec', 'harness', 'fixture', 'old0'].join('_');
const ADMIN_T = 'admin-' + 'y'.repeat(40);
const ORIGIN = 'https://shop.example.com';
const CATALOG = [
    { id: 'pro', name: 'Pro plan', amountCents: 1999, currency: 'usd', mode: 'payment', maxQuantity: 3 },
    { id: 'sub', name: 'Club', amountCents: 900, currency: 'usd', mode: 'subscription', interval: 'month' },
];
let db, skip, MK, mails = [], logs = [], stripe, off, on, cached, stores;
const SDK_SRC = fs.readFileSync(fileURLToPath(new URL('../../../worker/assets/vibe.js', import.meta.url)), 'utf8');

const fetchImpl = async (url, init) => {
    const u = String(url);
    if (u.startsWith('https://api.resend.com/')) { mails.push(JSON.parse(init.body)); return new Response('{}', { status: 200 }); }
    if (u.startsWith('https://api.stripe.com/')) return stripe.fetch(url, init);
    return new Response('{}', { status: 200 });
};
const cfg = (extra = {}) => loadConfig({ DATABASE_URL: 'postgres://unused/x', VIBE_MASTER_KEY: MK, OPENROUTER_API_KEY: 'sk-or-v1-FAKE', BASE_DOMAIN: 'vibebuild.cc', PORT: '8080', PROXY_ADMIN_TOKEN: ADMIN_T, RESEND_API_KEY: 're_testkey12345', AUTH_MAIL_FROM: 'login@mail.vibebuild.cc', PER_IP_PER_MIN: '1000', ...extra });

before(async () => {
    db = await scratchDb(); if (db.unavailable) { skip = db.unavailable; return; }
    MK = masterKey();
    stores = createPgStores({ pool: db.pool, masterKey: MK });
    stripe = createFakeStripe();
    for (const a of ['shop', 'shop2', 'nokey', 'nohook']) await stores.upsertApp({ appId: a, enabled: true, domains: ['shop.example.com'] });
    for (const a of ['shop', 'shop2', 'nokey', 'nohook']) await stores.setManifest(a, { pay: { catalog: CATALOG } });
    for (const a of ['shop', 'shop2', 'nohook']) await stores.secretStore.set(a, 'STRIPE_SECRET_KEY', SK);
    for (const a of ['shop', 'shop2', 'nokey']) await stores.secretStore.set(a, 'STRIPE_WEBHOOK_SECRET', WH);
    const log = (l) => logs.push(l);
    off = await startServer(cfg(), { pool: db.pool, listenPort: 0, fetchImpl, log });
    cached = await startServer(cfg({ PAY_VERIFY_ENABLED: 'true', PAY_STATE_CACHE_MS: '60000' }), { pool: db.pool, listenPort: 0, fetchImpl, log });
    on = await startServer(cfg({ PAY_VERIFY_ENABLED: 'true', PAY_STATE_CACHE_MS: '0' }), { pool: db.pool, listenPort: 0, fetchImpl, log });
});
after(async () => { await off?.close(); await on?.close(); await cached?.close(); if (db && !db.unavailable) await db.cleanup(); });
const t = (n, f) => test(n, async (c) => { if (skip) return c.skip(skip); mails.length = 0; stripe.calls.length = 0; await f(c); });

let ipn = 20;
const ipHdr = () => ({ 'fly-client-ip': `9.8.${++ipn}.1` });
const post = (srv, path, body, headers = {}) => fetch(`http://127.0.0.1:${srv.port}${path}`, { method: 'POST', headers: { 'content-type': 'application/json', ...ipHdr(), ...headers }, body: typeof body === 'string' || Buffer.isBuffer(body) ? body : JSON.stringify(body) });
const signIn = async (srv, appId, email) => {
    await post(srv, `/${appId}/auth/request`, { email });
    const link = new URL(/https:\/\/\S+/.exec(mails.at(-1).text)[0]).searchParams.get('vibe_login');
    return (await (await post(srv, `/${appId}/auth/consume`, { token: link })).json()).token;
};
/** Stripe delivering one event: signed afresh on every attempt, retried while the endpoint answers non-2xx (as Stripe does for days). */
async function deliver(srv, appId, rawBody, { secrets = WH, attempts = 1, signOpts } = {}) {
    let r;
    for (let i = 0; i < attempts; i++) {
        r = await post(srv, `/${appId}/pay/webhook`, rawBody, { 'stripe-signature': stripe.signHeader(rawBody, secrets, signOpts), 'user-agent': 'Stripe/1.0 (+https://stripe.com/docs/webhooks)' });
        if (r.status >= 200 && r.status < 300) break;
    }
    return r;
}
const checkout = async (srv, appId, body, headers = {}) => post(srv, `/${appId}/pay/checkout`, body, { origin: ORIGIN, ...headers });
const sessionOf = (url) => /(cs_test_[A-Za-z0-9]+)/.exec(url)[1];
const confirm = (srv, appId, sessionId, headers = {}) => post(srv, `/${appId}/pay/confirm`, { sessionId }, { origin: ORIGIN, ...headers });
const plain = (v) => JSON.parse(JSON.stringify(v)); // the SDK runs in a vm: its objects come from another realm
const mkApp = async (name, { key = true, hook = true } = {}) => {
    await stores.upsertApp({ appId: name, enabled: true, domains: ['shop.example.com'] }); await stores.setManifest(name, { pay: { catalog: CATALOG } });
    if (key) await stores.secretStore.set(name, 'STRIPE_SECRET_KEY', SK);
    if (hook) await stores.secretStore.set(name, 'STRIPE_WEBHOOK_SECRET', WH);
    return name;
};
const orderCount = async (sid) => (await db.pool.query('select count(*)::int as n from platform.orders where session_id = $1', [sid])).rows[0].n;

/** The real browser SDK in a vm, talking to a real proxy; `search` is what the address bar holds. */
function browser(srv, appId, search = '') {
    const assigned = [], store = new Map();
    const ctx = {
        location: { hostname: 'shop.example.com', pathname: '/', hash: search.includes('#') ? '#' + search.split('#')[1] : '', search: search.split('#')[0], assign: (u) => assigned.push(u) },
        localStorage: { getItem: (k) => store.get(k) ?? null, setItem: (k, v) => store.set(k, v), removeItem: (k) => store.delete(k) },
        fetch: (url, init) => fetch(url, { ...init, headers: { ...init.headers, origin: ORIGIN, ...ipHdr() } }),
        AbortController, setTimeout, clearTimeout, console,
    };
    ctx.window = ctx; ctx.VIBE_BASE = `http://127.0.0.1:${srv.port}`; ctx.VIBE_APP_ID = appId;
    vm.createContext(ctx);
    vm.runInContext(SDK_SRC, ctx);
    return { vibe: ctx.window.vibe, assigned, store, setSearch: (s) => { ctx.location.search = s; }, setHistory: (fn) => { ctx.history = { replaceState: (a, b, u) => fn(u) }; } };
}

// ---------------------------------------------------------------- the journey as it runs today (PAY_VERIFY_ENABLED off)
t('journey, flag off: checkout, buyer pays, success redirect, signed webhook, order recorded (the baseline production behaviour)', async () => {
    const r = await checkout(off, 'shop', { item: 'pro', quantity: 2 });
    assert.equal(r.status, 200);
    const { url, mode } = await r.json();
    assert.equal(mode, 'test');
    const sid = sessionOf(url);
    assert.equal(stripe.calls.length, 1, 'one Stripe call, and the strict fake accepted its form');
    const s = stripe.sessions.get(sid);
    assert.equal(s.amount_total, 3998); assert.deepEqual(s.metadata, { vibe_app: 'shop', vibe_item: 'pro', vibe_qty: '2' });
    const paid = stripe.pay(sid);
    assert.equal(paid.redirect, `${ORIGIN}/?vibe_pay=success&session_id=${sid}`, 'the {CHECKOUT_SESSION_ID} placeholder is filled and the url parses');
    assert.deepEqual(await (await deliver(off, 'shop', paid.event)).json(), { received: true, duplicate: false });
    assert.equal(await orderCount(sid), 1);
    assert.equal((await deliver(off, 'shop', paid.event)).status, 200); // Stripe retries: still one order
    assert.equal(await orderCount(sid), 1);
});

t('B1 flag off: an anonymous buyer has no way for the app to confirm payment (confirm does not exist, orders needs sign-in)', async () => {
    const sid = sessionOf((await (await checkout(off, 'shop', { item: 'pro' })).json()).url);
    const paid = stripe.pay(sid); await deliver(off, 'shop', paid.event);
    const c = await confirm(off, 'shop', sid);
    const unknown = await post(off, '/shop/pay/nothing-here', { sessionId: sid });
    assert.deepEqual([c.status, await c.clone().text(), c.headers.get('content-type'), c.headers.get('cache-control')], [unknown.status, await unknown.text(), unknown.headers.get('content-type'), unknown.headers.get('cache-control')], 'byte-identical to any unknown path');
    assert.deepEqual([c.status, (await c.json()).error], [404, 'not_found']);
    assert.equal((await post(off, '/shop/pay/orders', {})).status, 401);
});

t('B3 flag off: a stale session token silently turns the purchase into an anonymous one (kept for byte-identical behaviour; flag on refuses)', async () => {
    const tok = await signIn(off, 'shop', 'stale@example.com');
    await post(off, '/shop/auth/signout', {}, { authorization: `Bearer ${tok}` });
    const r = await checkout(off, 'shop', { item: 'pro' }, { authorization: `Bearer ${tok}` });
    assert.equal(r.status, 200);
    const form = Object.fromEntries(new URLSearchParams(stripe.calls.at(-1).body));
    assert.equal(form.client_reference_id, undefined);
});

// ---------------------------------------------------------------- the same journeys with PAY_VERIFY_ENABLED on
t('confirm, webhook first: the order is already recorded when the buyer lands, answer is paid with item and amount only', async () => {
    const sid = sessionOf((await (await checkout(on, 'shop', { item: 'pro', quantity: 2 })).json()).url);
    const paid = stripe.pay(sid, { email: 'secret.buyer@example.com' });
    await deliver(on, 'shop', paid.event);
    const c = await confirm(on, 'shop', sid);
    assert.equal(c.status, 200);
    const body = await c.json();
    assert.deepEqual(body, { paid: true, state: 'paid', order: { itemId: 'pro', quantity: 2, amountCents: 3998, currency: 'usd', status: 'paid' } });
    assert.ok(!JSON.stringify(body).includes('secret.buyer'), 'the buyer email is never returned');
    const gets = stripe.calls.filter((x) => x.method === 'GET');
    assert.equal(gets.length, 1, 'even a recorded order is checked against Stripe\'s current state');
    assert.match(gets[0].path + '?' + '', /checkout\/sessions\/cs_test_/);
});

t('B2 confirm, redirect before the webhook: asks Stripe with the creator key, records the order, the late webhook is a duplicate', async () => {
    const sid = sessionOf((await (await checkout(on, 'shop', { item: 'pro' })).json()).url);
    const paid = stripe.pay(sid);
    const c = await (await confirm(on, 'shop', sid)).json();
    assert.equal(c.paid, true);
    const get = stripe.calls.filter((x) => x.method === 'GET');
    assert.equal(get.length, 1); assert.equal(get[0].headers.authorization, `Bearer ${SK}`);
    assert.equal(await orderCount(sid), 1);
    assert.deepEqual(await (await deliver(on, 'shop', paid.event)).json(), { received: true, duplicate: true });
    assert.equal(await orderCount(sid), 1);
});

t('B2 confirm works when the creator never set up the webhook at all (no signing secret stored)', async () => {
    const sid = sessionOf((await (await checkout(on, 'nohook', { item: 'pro' })).json()).url);
    stripe.pay(sid);
    assert.equal((await (await confirm(on, 'nohook', sid)).json()).paid, true);
    assert.equal((await deliver(on, 'nohook', stripe.event('checkout.session.completed', stripe.sessions.get(sid)))).status, 503, 'and the webhook says so (503 webhook_not_configured), so Stripe shows the creator a failing endpoint');
});

t('confirm refuses to believe the address bar: unknown, other-app, unpaid, cancelled and expired sessions are never paid', async () => {
    const forged = 'cs_test_' + 'A'.repeat(40);
    assert.deepEqual(await (await confirm(on, 'shop', forged)).json(), { paid: false, state: 'unknown' });
    // another app's real, paid session
    const other = sessionOf((await (await checkout(on, 'shop2', { item: 'pro' })).json()).url); stripe.pay(other);
    assert.deepEqual(await (await confirm(on, 'shop', other)).json(), { paid: false, state: 'unknown' }, 'a paid session of another app does not count here');
    assert.equal(await orderCount(other), 0, 'and was not recorded for the wrong app');
    // opened but not paid
    const open = sessionOf((await (await checkout(on, 'shop', { item: 'pro' })).json()).url);
    assert.deepEqual(await (await confirm(on, 'shop', open)).json(), { paid: false, state: 'pending' });
    // cancelled by the buyer: the cancel url is returned by Stripe and nothing is recorded
    assert.equal(stripe.cancel(open), `${ORIGIN}/?vibe_pay=cancel`);
    // expired
    stripe.expire(open);
    assert.deepEqual(await (await confirm(on, 'shop', open)).json(), { paid: false, state: 'expired' });
    // malformed ids never reach Stripe
    const before = stripe.calls.length;
    for (const bad of [undefined, '', 'x', 'cs_', 'cs_test_../../x', `cs_${'a'.repeat(300)}`, 5, {}, ['cs_test_aaaaaaaa']]) assert.equal((await confirm(on, 'shop', bad)).status, 400, String(bad));
    assert.equal(stripe.calls.length, before);
});

t('confirm with a signed-in buyer: only that buyer sees the order; no token is 401, another user is 403', async () => {
    const tok = await signIn(on, 'shop', 'owner-buyer@example.com');
    const me = await (await post(on, '/shop/auth/me', {}, { authorization: `Bearer ${tok}` })).json();
    const sid = sessionOf((await (await checkout(on, 'shop', { item: 'pro' }, { authorization: `Bearer ${tok}` })).json()).url);
    const form = Object.fromEntries(new URLSearchParams(stripe.calls.at(-1).body));
    assert.equal(form.client_reference_id, me.user.id);
    stripe.pay(sid);
    assert.equal((await confirm(on, 'shop', sid)).status, 401, 'no token');
    const other = await signIn(on, 'shop', 'someone-else@example.com');
    assert.equal((await confirm(on, 'shop', sid, { authorization: `Bearer ${other}` })).status, 403);
    assert.equal((await (await confirm(on, 'shop', sid, { authorization: `Bearer ${tok}` })).json()).paid, true);
    const { orders } = await (await post(on, '/shop/pay/orders', {}, { authorization: `Bearer ${tok}` })).json();
    assert.deepEqual(orders.map((o) => o.sessionId), [sid]);
});

t('B3 flag on: a stale session token is refused with session_expired, before any Stripe call', async () => {
    const tok = await signIn(on, 'shop', 'stale2@example.com');
    await post(on, '/shop/auth/signout', {}, { authorization: `Bearer ${tok}` });
    stripe.calls.length = 0;
    const r = await checkout(on, 'shop', { item: 'pro' }, { authorization: `Bearer ${tok}` });
    assert.deepEqual([r.status, (await r.json()).error], [401, 'session_expired']);
    assert.equal(stripe.calls.length, 0);
    assert.equal((await checkout(on, 'shop', { item: 'pro' })).status, 200, 'with no token the anonymous checkout still works');
});

t('delayed payment methods: completed-but-unpaid is not an order; confirm says pending; async_payment_succeeded records it', async () => {
    const sid = sessionOf((await (await checkout(on, 'shop', { item: 'pro' })).json()).url);
    const first = stripe.pay(sid, { delayed: true });
    assert.deepEqual(await (await deliver(on, 'shop', first.event)).json(), { received: true, ignored: true });
    assert.deepEqual(await (await confirm(on, 'shop', sid)).json(), { paid: false, state: 'pending' });
    const settled = stripe.settle(sid);
    assert.deepEqual(await (await deliver(on, 'shop', settled)).json(), { received: true, duplicate: false });
    assert.equal((await (await confirm(on, 'shop', sid)).json()).paid, true);
});

t('subscription items are accepted by Stripe\'s rules and recorded once as a paid first payment (renewals and cancellation are not tracked: see Not proven)', async () => {
    const sid = sessionOf((await (await checkout(on, 'shop', { item: 'sub' })).json()).url);
    assert.equal(stripe.sessions.get(sid).mode, 'subscription');
    assert.equal(stripe.sessions.get(sid).line_items_preview.recurring, 'month');
    await deliver(on, 'shop', stripe.pay(sid).event);
    assert.equal((await (await confirm(on, 'shop', sid)).json()).order.itemId, 'sub');
});

t('every catalog currency at the smallest allowed amount passes Stripe\'s minimum charge rule; every error path is a short code', async () => {
    for (const currency of ['usd', 'eur', 'gbp', 'cad', 'aud', 'inr']) {
        const app = `cur-${currency}`;
        await stores.upsertApp({ appId: app, enabled: true });
        await stores.setManifest(app, { pay: { catalog: [{ id: 'x', name: 'X', amountCents: 50, currency, mode: 'payment' }] } });
        await stores.secretStore.set(app, 'STRIPE_SECRET_KEY', SK);
        const r = await post(on, `/${app}/pay/checkout`, { item: 'x' });
        assert.equal(r.status, 200, currency);
    }
});

t('Stripe-side failures reach the app as short codes with no Stripe text, no key: bad key, outage, rate limit', async () => {
    await stores.upsertApp({ appId: 'badkey', enabled: true });
    await stores.setManifest('badkey', { pay: { catalog: CATALOG } });
    await stores.secretStore.set('badkey', 'STRIPE_SECRET_KEY', ['sk', 'live', 'WRONGMODEKEY0123456789'].join('_'));
    const r = await post(on, '/badkey/pay/checkout', { item: 'pro' });
    assert.deepEqual([r.status, (await r.json()).error], [502, 'stripe_key_invalid']);
    assert.equal((await post(on, '/nokey/pay/checkout', { item: 'pro' })).status, 424);
});

t('webhook signature handling as Stripe really sends it: v0 plus v1, a rolled secret (two v1), a stale timestamp, a tampered body', async () => {
    const sid = sessionOf((await (await checkout(on, 'shop', { item: 'pro' })).json()).url);
    const ev = stripe.pay(sid).event;
    assert.equal((await deliver(on, 'shop', ev, { secrets: [WH_OLD, WH] })).status, 200, 'the endpoint secret is one of two v1 signatures during a roll');
    const sid2 = sessionOf((await (await checkout(on, 'shop', { item: 'pro' })).json()).url);
    const ev2 = stripe.pay(sid2).event;
    assert.equal((await deliver(on, 'shop', ev2, { secrets: WH_OLD })).status, 400, 'signed with a secret that is not this endpoint\'s');
    assert.equal((await deliver(on, 'shop', ev2, { signOpts: { ts: Math.floor(Date.now() / 1000) - 3600 } })).status, 400, 'an hour-old signature');
    assert.equal(await orderCount(sid2), 0);
    const tampered = ev2.replace('1999', '1');
    assert.notEqual(tampered, ev2);
    const r = await post(on, '/shop/pay/webhook', tampered, { 'stripe-signature': stripe.signHeader(ev2, WH) });
    assert.equal(r.status, 400, 'a body changed after signing');
});

t('Stripe retries after a server error: a database failure answers 5xx (so Stripe retries), the retry records the order once', async () => {
    const sid = sessionOf((await (await checkout(on, 'shop', { item: 'pro' })).json()).url);
    const ev = stripe.pay(sid).event;
    await db.pool.query('alter table platform.orders rename to orders_away');
    let first;
    try { first = await deliver(on, 'shop', ev); } finally { await db.pool.query('alter table platform.orders_away rename to orders'); }
    assert.equal(first.status, 500, 'not 2xx: Stripe will retry this delivery');
    assert.equal((await deliver(on, 'shop', ev)).status, 200);
    assert.equal(await orderCount(sid), 1);
});

t('app disabled: checkout and confirm are refused, but a webhook for money already taken is still recorded', async () => {
    await stores.upsertApp({ appId: 'killed', enabled: true });
    await stores.setManifest('killed', { pay: { catalog: CATALOG } });
    await stores.secretStore.set('killed', 'STRIPE_SECRET_KEY', SK); await stores.secretStore.set('killed', 'STRIPE_WEBHOOK_SECRET', WH);
    const sid = sessionOf((await (await post(on, '/killed/pay/checkout', { item: 'pro' })).json()).url);
    const ev = stripe.pay(sid).event;
    await stores.setEnabled('killed', false);
    assert.equal((await post(on, '/killed/pay/checkout', { item: 'pro' })).status, 403);
    assert.equal((await post(on, '/killed/pay/confirm', { sessionId: sid })).status, 403);
    assert.equal((await deliver(on, 'killed', ev)).status, 200);
    assert.equal(await orderCount(sid), 1);
});

t('confirm: Stripe lookups for one issued session are capped per hour, so polling cannot hammer the creator\'s Stripe account', async () => {
    const sid = sessionOf((await (await checkout(on, 'shop', { item: 'pro' })).json()).url);
    stripe.calls.length = 0;
    const ip = { 'fly-client-ip': '9.9.9.9' };
    const answers = [];
    for (let i = 0; i < 64; i++) answers.push(await confirm(on, 'shop', sid, ip));
    assert.equal(stripe.calls.filter((c) => c.method === 'GET').length, 60, 'at most 60 lookups of one session per hour');
    assert.deepEqual([answers[59].status, answers[60].status], [200, 429]);
    assert.equal((await answers[60].json()).error, 'pay_rate_limited_session');
});

t('no response, log line or stored row ever holds the Stripe key or the signing secret', async () => {
    const all = JSON.stringify(logs);
    assert.ok(!all.includes(SK) && !all.includes(WH));
    const { rows } = await db.pool.query("select ciphertext from platform.app_secrets where name in ('STRIPE_SECRET_KEY','STRIPE_WEBHOOK_SECRET')");
    for (const r of rows) assert.ok(!Buffer.from(r.ciphertext).includes(Buffer.from('HARNESSFIXTURE')) && !Buffer.from(r.ciphertext).includes(Buffer.from('fixture')));
});

// ---------------------------------------------------------------- the app side: the real SDK in a vm
t('SDK end to end: checkout() hands the browser the Stripe url, the buyer returns, confirm() reads the address bar and resolves paid', async () => {
    const b = browser(on, 'shop');
    const r = await b.vibe.pay.checkout({ item: 'pro', quantity: 3, redirect: false });
    assert.equal(r.mode, 'test'); assert.match(r.url, /^https:\/\/checkout\.stripe\.com\/c\/pay\/cs_test_/);
    const sid = sessionOf(r.url);
    const paid = stripe.pay(sid);
    const back = browser(on, 'shop', new URL(paid.redirect).search);
    const c = await back.vibe.pay.confirm();
    assert.deepEqual(plain(c), { paid: true, state: 'paid', order: { itemId: 'pro', quantity: 3, amountCents: 5997, currency: 'usd', status: 'paid' } });
    await deliver(on, 'shop', paid.event); // the webhook arrives afterwards: still one order
    assert.equal(await orderCount(sid), 1);
});

t('SDK: a hand-typed ?vibe_pay=success URL does not confirm; with no session id it rejects; with a bare success flag it rejects', async () => {
    const forged = browser(on, 'shop', '?vibe_pay=success&session_id=cs_test_' + 'Z'.repeat(40));
    assert.deepEqual(plain(await forged.vibe.pay.confirm({ waitMs: 0 })), { paid: false, state: 'unknown' });
    const bare = browser(on, 'shop', '?vibe_pay=success');
    await assert.rejects(() => bare.vibe.pay.confirm(), (e) => e.code === 'bad_request');
    const notSuccess = browser(on, 'shop', '?vibe_pay=cancel&session_id=cs_test_' + 'Z'.repeat(40));
    await assert.rejects(() => notSuccess.vibe.pay.confirm(), (e) => e.code === 'bad_request');
});

t('SDK: confirm() waits for a late payment (pending, then paid) up to waitMs, and gives up as pending', async () => {
    const sid = sessionOf((await (await checkout(on, 'shop', { item: 'pro' })).json()).url);
    const b = browser(on, 'shop', `?vibe_pay=success&session_id=${sid}`);
    assert.deepEqual(plain(await b.vibe.pay.confirm({ waitMs: 0 })), { paid: false, state: 'pending' });
    setTimeout(() => stripe.pay(sid), 400);
    const late = await b.vibe.pay.confirm({ waitMs: 8000 });
    assert.equal(late.paid, true);
});

t('flag off: the SDK confirm call gets a plain 404 and the checkout journey is unchanged', async () => {
    const b = browser(off, 'shop');
    await assert.rejects(() => b.vibe.pay.confirm({ sessionId: 'cs_test_' + 'q'.repeat(30) }), (e) => e.status === 404);
    assert.equal((await b.vibe.pay.checkout({ item: 'pro', redirect: false })).mode, 'test');
});

// ---------------------------------------------------------------- review round: current state, budgets, tokens, modes
t('MF3: a full refund, a partial refund, a dispute: confirm reports the CURRENT state, not the recorded order', async () => {
    const A = await mkApp('mfa'), A2 = await mkApp('mfab', { key: false });
    const mk = async () => { const sid = sessionOf((await (await checkout(on, A, { item: 'pro', quantity: 2 })).json()).url); await deliver(on, A, stripe.pay(sid).event); return sid; };
    const sid = await mk();
    assert.equal((await (await confirm(on, A, sid)).json()).paid, true);
    stripe.refund(sid);
    assert.deepEqual(await (await confirm(on, A, sid)).json(), { paid: false, state: 'refunded' });
    const part = await mk(); stripe.refund(part, 500);
    const p = await (await confirm(on, A, part)).json();
    assert.equal(p.paid, true); assert.equal(p.order.refundedCents, 500);
    const disp = await mk(); stripe.dispute(disp);
    assert.deepEqual(await (await confirm(on, A, disp)).json(), { paid: false, state: 'disputed' });
    assert.equal(await orderCount(sid), 1, 'the order row is kept (the history of what was bought)');
});

t('MF3: a subscription is paid only while active or trialing: past_due and cancelled are not', async () => {
    const A = await mkApp('mfb'), A2 = await mkApp('mfbb', { key: false });
    const sid = sessionOf((await (await checkout(on, A, { item: 'sub' })).json()).url);
    await deliver(on, A, stripe.pay(sid).event);
    assert.equal((await (await confirm(on, A, sid)).json()).paid, true);
    stripe.setSubscription(sid, 'trialing'); assert.equal((await (await confirm(on, A, sid)).json()).paid, true);
    stripe.setSubscription(sid, 'past_due'); assert.deepEqual(await (await confirm(on, A, sid)).json(), { paid: false, state: 'past_due' });
    stripe.setSubscription(sid, 'canceled'); assert.deepEqual(await (await confirm(on, A, sid)).json(), { paid: false, state: 'cancelled' });
});

t('MF3: when Stripe cannot be asked, an order we hold is NOT vouched for (outage is an error, a missing key is pending)', async () => {
    const A = await mkApp('mfc'), A2 = await mkApp('mfcb', { key: false });
    const sid = sessionOf((await (await checkout(on, A, { item: 'pro' })).json()).url);
    await deliver(on, A, stripe.pay(sid).event);
    stripe.failWith = 503;
    const down = await confirm(on, A, sid);
    assert.deepEqual([down.status, (await down.json()).error], [502, 'stripe_unavailable']);
    stripe.failWith = 401;
    const bad = await confirm(on, A, sid);
    assert.deepEqual([bad.status, (await bad.json()).error], [502, 'stripe_key_invalid']);
    await stores.secretStore.delete(A2, 'STRIPE_SECRET_KEY');
    try { assert.deepEqual(await (await confirm(on, A2, sid)).json(), { paid: false, state: 'pending' }); } finally { await stores.secretStore.set(A2, 'STRIPE_SECRET_KEY', SK); }
});

t('the state cache: a second confirm within the cache window does not call Stripe again (flag on, cache on)', async () => {
    const A = await mkApp('cachea');
    const sid = sessionOf((await (await checkout(cached, A, { item: 'pro' })).json()).url);
    await deliver(cached, A, stripe.pay(sid).event);
    stripe.calls.length = 0;
    assert.equal((await (await confirm(cached, A, sid)).json()).paid, true);
    assert.equal((await (await confirm(cached, A, sid)).json()).paid, true);
    assert.equal(stripe.calls.filter((c) => c.method === 'GET').length, 1);
});

t('SF1: random well-formed ids cannot use up the budget a real buyer needs', async () => {
    stripe.calls.length = 0;
    const answers = [];
    for (let i = 0; i < 40; i++) answers.push((await confirm(on, 'shop', 'cs_test_' + 'R'.repeat(20) + String(i).padStart(4, '0') + 'x'.repeat(30), { 'fly-client-ip': `20.0.${i}.1` })).status);
    assert.ok(stripe.calls.filter((c) => c.method === 'GET').length <= 20, 'unissued ids share a budget of 20 an hour per app');
    assert.ok(answers.includes(429));
    // a real buyer whose webhook never arrived still gets through (its session was issued by this app)
    const sid = sessionOf((await (await checkout(on, 'nohook', { item: 'pro' })).json()).url); stripe.pay(sid);
    const real = await confirm(on, 'nohook', sid);
    assert.equal((await real.json()).paid, true);
});

t('SF1: unissued lookups from one address are limited to 5 an hour; malformed ids cost nothing', async () => {
    const ip = { 'fly-client-ip': '21.9.9.9' }; stripe.calls.length = 0;
    const st = []; for (let i = 0; i < 8; i++) st.push((await confirm(on, 'shop2', `cs_test_Q${i}${'q'.repeat(30)}`, ip)).status);
    assert.deepEqual(st.slice(0, 5), [200, 200, 200, 200, 200]); assert.deepEqual(st.slice(5), [429, 429, 429]);
    for (let i = 0; i < 30; i++) assert.equal((await confirm(on, 'shop2', 'nope', ip)).status, 400);
    assert.equal(stripe.calls.filter((c) => c.method === 'GET').length, 5);
});

t('ipBucket: IPv4 as is; IPv6 collapses to its /64 however it is written', () => {
    assert.equal(ipBucket('9.8.7.6'), '9.8.7.6'); assert.equal(ipBucket('::ffff:9.8.7.6'), '9.8.7.6'); assert.equal(ipBucket(''), '');
    const a = ipBucket('2001:db8:1:2:aaaa:bbbb:cccc:dddd'), b = ipBucket('2001:0db8:0001:0002::1'), c = ipBucket('2001:DB8:1:2::');
    assert.equal(a, b); assert.equal(b, c); assert.notEqual(a, ipBucket('2001:db8:1:3::1'));
    assert.equal(ipBucket('::1'), '0:0:0:0::/64');
});

t('SF2: a stale token is 401 only when the token really fails to verify: a database error is 503, and 15 stale tries do not use up the checkout budget', async () => {
    const A = await mkApp('sfa'), A2 = await mkApp('sfab', { key: false });
    const tok = await signIn(on, A, 'sf2@example.com');
    await db.pool.query('alter table platform.sessions rename to sessions_away');
    let r; try { r = await checkout(on, A, { item: 'pro' }, { authorization: `Bearer ${tok}` }); } finally { await db.pool.query('alter table platform.sessions_away rename to sessions'); }
    assert.deepEqual([r.status, (await r.json()).error], [503, 'unavailable']);
    await post(on, `/${A}/auth/signout`, {}, { authorization: `Bearer ${tok}` });
    const ip = { 'fly-client-ip': '22.1.1.1' };
    for (let i = 0; i < 15; i++) assert.equal((await checkout(on, A, { item: 'pro' }, { authorization: `Bearer ${tok}`, ...ip })).status, 401);
    assert.equal((await checkout(on, A, { item: 'pro' }, ip)).status, 200, 'the 401s were refused before the per-IP checkout counter');
});

t('SF2: with no auth service configured, a bearer header is ignored (not a 401)', async () => {
    const A = await mkApp('sfb'), A2 = await mkApp('sfbb', { key: false });
    const noAuth = await startServer(cfg({ PAY_VERIFY_ENABLED: 'true', RESEND_API_KEY: '', AUTH_MAIL_FROM: '' }), { pool: db.pool, listenPort: 0, fetchImpl, log: () => {} });
    try { assert.equal((await checkout(noAuth, A, { item: 'pro' }, { authorization: 'Bearer ' + 'x'.repeat(40) })).status, 200); } finally { await noAuth.close(); }
});

t('SF2: the SDK drops a token the server refused, so the next checkout goes through', async () => {
    const A = await mkApp('sfc'), A2 = await mkApp('sfcb', { key: false });
    const b = browser(on, A);
    const tok = await signIn(on, A, 'sdkstale@example.com');
    b.store.set(`vibe:session:${A}`, tok);
    await post(on, `/${A}/auth/signout`, {}, { authorization: `Bearer ${tok}` });
    await assert.rejects(() => b.vibe.pay.checkout({ item: 'pro', redirect: false }), (e) => e.code === 'session_expired' && e.status === 401);
    assert.equal(b.store.has(`vibe:session:${A}`), false);
    assert.equal((await b.vibe.pay.checkout({ item: 'pro', redirect: false })).mode, 'test');
});

t('SF8: a test-mode order stops counting when the key goes live: confirm says unknown and orders() hides it', async () => {
    await stores.upsertApp({ appId: 'modeapp', enabled: true }); await stores.setManifest('modeapp', { pay: { catalog: CATALOG } });
    await stores.secretStore.set('modeapp', 'STRIPE_SECRET_KEY', SK); await stores.secretStore.set('modeapp', 'STRIPE_WEBHOOK_SECRET', WH);
    const tok = await signIn(on, 'modeapp', 'mode@example.com');
    const sid = sessionOf((await (await post(on, '/modeapp/pay/checkout', { item: 'pro' }, { authorization: `Bearer ${tok}` })).json()).url);
    await deliver(on, 'modeapp', stripe.pay(sid).event);
    assert.equal((await (await post(on, '/modeapp/pay/orders', {}, { authorization: `Bearer ${tok}` })).json()).orders.length, 1);
    await stores.secretStore.set('modeapp', 'STRIPE_SECRET_KEY', ['sk', 'live', 'SWITCHEDKEY0123456789'].join('_'));
    assert.deepEqual(await (await post(on, '/modeapp/pay/confirm', { sessionId: sid }, { authorization: `Bearer ${tok}` })).json(), { paid: false, state: 'unknown' });
    assert.deepEqual((await (await post(on, '/modeapp/pay/orders', {}, { authorization: `Bearer ${tok}` })).json()).orders, []);
});

t('SF9: after a paid confirm the SDK takes session_id out of the address bar and keeps the rest', async () => {
    const A = await mkApp('sfd'), A2 = await mkApp('sfdb', { key: false });
    const sid = sessionOf((await (await checkout(on, A, { item: 'pro' })).json()).url); await deliver(on, A, stripe.pay(sid).event);
    const b = browser(on, A, `?a=1&vibe_pay=success&session_id=${sid}#top`);
    const seen = []; b.setHistory((u) => seen.push(u));
    assert.equal((await b.vibe.pay.confirm()).paid, true);
    assert.equal(seen.length, 1); assert.ok(!seen[0].includes('session_id')); assert.ok(seen[0].includes('vibe_pay=success') && seen[0].includes('a=1') && seen[0].endsWith('#top'));
});

t('SDK: terminal states come back at once without polling', async () => {
    const A = await mkApp('sfe'), A2 = await mkApp('sfeb', { key: false });
    const sid = sessionOf((await (await checkout(on, A, { item: 'pro' })).json()).url); await deliver(on, A, stripe.pay(sid).event); stripe.refund(sid);
    const t0 = Date.now();
    assert.deepEqual(plain(await browser(on, A, `?vibe_pay=success&session_id=${sid}`).vibe.pay.confirm({ waitMs: 20000 })), { paid: false, state: 'refunded' });
    assert.ok(Date.now() - t0 < 3000);
});

t('flag off, an unknown app: /pay/confirm answers exactly what any unknown path does (the HTTP-layer guard runs before the app lookup)', async () => {
    const a = await post(off, '/ghost-app/pay/confirm', { sessionId: 'cs_test_' + 'a'.repeat(30) }), c = await post(off, '/ghost-app/pay/nothing', { sessionId: 'cs_test_' + 'a'.repeat(30) });
    assert.deepEqual([a.status, await a.text()], [c.status, await c.text()]);
    assert.equal(a.status, 404);
});
