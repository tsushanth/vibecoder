// "Connect with Stripe": routes, the service against a fake Stripe client and a fake proxy admin, the return page, and what the
// secrets list tells the clients. No network, no real Stripe (the real test-mode run is scripts/stripe-connect-testmode.mjs).
import '../helpers/env.mjs';
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import { listen } from '../helpers/http.mjs';
import { stubSupabase, eqOf } from '../helpers/supabaseStub.mjs';
import { ProxyAdminError } from '../../services/proxyAdmin.js';
import { createStripeConnect, connectEnabled } from '../../services/stripeConnect.js';
const { supabase } = await import('../../config/database.js');
const { createStripeConnectRouter, createStripeConnectReturnRouter } = await import('../../routes/stripeConnect.routes.js');
const { createSecretsRouter } = await import('../../routes/secrets.routes.js');

const PID = '11111111-2222-3333-4444-555555555555';
const PID2 = '22222222-2222-3333-4444-555555555555';
const projects = {
    [PID]: { id: PID, creator_id: 'owner-1', preview_url: 'https://prev-11111111.vibebuild.cc', published_url: 'https://my-app.vibebuild.cc' },
    [PID2]: { id: PID2, creator_id: 'owner-1', preview_url: null, published_url: null },
};
stubSupabase(supabase, (q) => {
    if (q.table !== 'projects') return { data: null, error: null };
    const row = projects[eqOf(q, 'id')];
    return row ? { data: row, error: null } : { data: null, error: { code: 'PGRST116' } };
});
const tokens = { 'tok-owner': 'owner-1', 'tok-other': 'other-2' };
const verifyUser = async (req) => tokens[(req.headers.authorization || '').replace('Bearer ', '')] || null;

// fake proxy admin: connections per app id, unknown apps until registered
const conns = new Map(); const known = new Set(['prev-11111111', 'my-app']); const pcalls = [];
let secretsList = [];
const unknown = () => new ProxyAdminError(404, 'unknown_app');
const proxyAdmin = {
    configured: true,
    async getStripeConnection(app) { pcalls.push(['get', app]); if (!known.has(app)) throw unknown(); return { connection: conns.get(app) ?? null }; },
    async setStripeConnection(app, c) { pcalls.push(['set', app, c.accountId, c.chargesEnabled]); if (!known.has(app)) throw unknown(); conns.set(app, { ...c }); return null; },
    async deleteStripeConnection(app) { pcalls.push(['delete', app]); if (!known.has(app)) throw unknown(); conns.delete(app); return null; },
    async registerApp(app) { pcalls.push(['register', app]); known.add(app); return null; },
    async listSecrets() { return secretsList; },
    async getApp() { return { enabled: false, connectors: [], pay: { items: 2 } }; },
    async getUsage() { return { totals: { pay_checkout: { errors: 2 } } }; },
};
// fake Stripe client (the methods services/stripeConnect.js uses)
const scalls = []; let stripeBehavior = {};
const stripe = {
    accounts: {
        async create(p) { scalls.push(['create', p]); if (stripeBehavior.create) return stripeBehavior.create(p); return { id: 'acct_FAKE1', charges_enabled: false, details_submitted: false }; },
        async retrieve(id) { scalls.push(['retrieve', id]); if (stripeBehavior.retrieve) return stripeBehavior.retrieve(id); return { id, charges_enabled: false, details_submitted: false }; },
    },
    accountLinks: { async create(p) { scalls.push(['link', p]); if (stripeBehavior.link) return stripeBehavior.link(p); return { url: `https://connect.stripe.com/setup/s/${p.account}/abc` }; } },
    oauth: { async deauthorize(p) { scalls.push(['deauthorize', p]); return { stripe_user_id: p.stripe_user_id }; } },
};
const logs = [];
const service = createStripeConnect({ stripe, proxyAdmin, livemode: false, clientId: 'ca_FAKE', log: (m) => logs.push(m) });
let srv, offSrv;
before(async () => {
    const app = express();
    app.use('/api/projects/:id/stripe-connect', createStripeConnectRouter({ connect: service, enabled: true, supabase, verifyUser, selfUrl: 'https://api.example.test', log: (m) => logs.push(m), maxPerMinute: 500 }));
    app.use('/api/projects/:id/secrets', createSecretsRouter({ supabase, verifyUser, proxyAdmin, stripeConnect: service, log: (m) => logs.push(m), maxPerMinute: 500 }));
    app.use('/api/stripe-connect/return', createStripeConnectReturnRouter({ webAppUrl: 'https://web.example.test' }));
    srv = await listen(app);
    const off = express();
    off.use('/api/projects/:id/stripe-connect', createStripeConnectRouter({ connect: null, enabled: false, supabase, verifyUser }));
    off.use('/api/projects/:id/secrets', createSecretsRouter({ supabase, verifyUser, proxyAdmin, log: () => {} }));
    offSrv = await listen(off);
});
after(async () => { await srv?.close(); await offSrv?.close(); });
const reset = () => { conns.clear(); pcalls.length = 0; scalls.length = 0; stripeBehavior = {}; secretsList = []; known.clear(); known.add('prev-11111111'); known.add('my-app'); };
const req = (s, method, path, { token = 'tok-owner', body } = {}) => fetch(`${s.base}${path}`, { method, redirect: 'manual', headers: { ...(token ? { authorization: `Bearer ${token}` } : {}), 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });

test('connectEnabled needs the exact switch and the platform key', () => {
    assert.equal(connectEnabled({ STRIPE_CONNECT_ENABLED: 'true', STRIPE_SECRET_KEY: 'sk_test_x' }), true);
    assert.equal(connectEnabled({ STRIPE_CONNECT_ENABLED: 'true' }), false);
    assert.equal(connectEnabled({ STRIPE_CONNECT_ENABLED: '1', STRIPE_SECRET_KEY: 'sk_test_x' }), false);
    assert.equal(connectEnabled({}), false);
});

test('switched off: the routes answer 404 connect_disabled and the secrets list has no connect field (manual path as before)', async () => {
    reset();
    const r = await req(offSrv, 'POST', `/api/projects/${PID}/stripe-connect/start`, { body: { client: 'web' } });
    assert.deepEqual([r.status, await r.json()], [404, { error: 'connect_disabled' }]);
    const s = await (await req(offSrv, 'GET', `/api/projects/${PID}/secrets`)).json();
    assert.equal(s.pay.connect, undefined);
    assert.deepEqual(s.required.map((x) => x.name), ['STRIPE_SECRET_KEY', 'STRIPE_WEBHOOK_SECRET']);
    assert.equal(scalls.length, 0);
});

test('auth: no token 401, someone else\'s project 403, unknown project 404; nothing reaches Stripe', async () => {
    reset();
    assert.equal((await req(srv, 'POST', `/api/projects/${PID}/stripe-connect/start`, { token: null, body: {} })).status, 401);
    assert.equal((await req(srv, 'POST', `/api/projects/${PID}/stripe-connect/start`, { token: 'tok-other', body: {} })).status, 403);
    assert.equal((await req(srv, 'POST', '/api/projects/99999999-0000-0000-0000-000000000000/stripe-connect/start', { body: {} })).status, 404);
    assert.equal((await req(srv, 'DELETE', `/api/projects/${PID}/stripe-connect`, { token: 'tok-other' })).status, 403);
    assert.equal(scalls.length, 0);
});

test('start: creates a Standard account once, stores only its id on the project and both subdomain apps, returns the onboarding link', async () => {
    reset();
    const r = await req(srv, 'POST', `/api/projects/${PID}/stripe-connect/start`, { body: { client: 'android' } });
    assert.equal(r.status, 200);
    assert.deepEqual(await r.json(), { url: 'https://connect.stripe.com/setup/s/acct_FAKE1/abc' });
    assert.deepEqual(scalls[0], ['create', { type: 'standard', metadata: { vibebuild_project: PID } }]);
    const link = scalls.find((c) => c[0] === 'link')[1];
    assert.equal(link.type, 'account_onboarding');
    assert.equal(link.return_url, `https://api.example.test/api/stripe-connect/return/${PID}?client=android&step=return`);
    assert.equal(link.refresh_url, `https://api.example.test/api/stripe-connect/return/${PID}?client=android&step=refresh`);
    assert.ok(pcalls.some((c) => c[0] === 'register' && c[1] === PID), 'the project app is registered when missing');
    for (const app of [PID, 'prev-11111111', 'my-app']) assert.deepEqual(conns.get(app), { accountId: 'acct_FAKE1', livemode: false, chargesEnabled: false, detailsSubmitted: false });
    // a second tap reuses the same account (no orphaned accounts)
    scalls.length = 0;
    await req(srv, 'POST', `/api/projects/${PID}/stripe-connect/start`, { body: {} });
    assert.deepEqual(scalls.map((c) => c[0]), ['retrieve', 'link']);
    assert.match(scalls[1][1].return_url, /client=web/);
});

test('start: an account the creator revoked is replaced by a new one; a test-mode leftover is not reused', async () => {
    reset();
    known.add(PID); conns.set(PID, { accountId: 'acct_GONE1', livemode: false, chargesEnabled: true, detailsSubmitted: true });
    stripeBehavior.retrieve = () => { throw Object.assign(new Error('x'), { type: 'StripePermissionError', statusCode: 403 }); };
    const r = await req(srv, 'POST', `/api/projects/${PID}/stripe-connect/start`, { body: {} });
    assert.equal(r.status, 200);
    assert.equal(conns.get(PID).accountId, 'acct_FAKE1');
    reset();
    known.add(PID); conns.set(PID, { accountId: 'acct_LIVE1', livemode: true, chargesEnabled: true, detailsSubmitted: true });
    await req(srv, 'POST', `/api/projects/${PID}/stripe-connect/start`, { body: {} });
    assert.equal(scalls[0][0], 'create');
});

test('start: Stripe failures are 502 stripe_unavailable with no Stripe text; a non-Stripe link is refused', async () => {
    reset();
    stripeBehavior.create = () => { throw Object.assign(new Error('Your account cannot create accounts sk_test_SECRET'), { type: 'StripeInvalidRequestError' }); };
    const r = await req(srv, 'POST', `/api/projects/${PID}/stripe-connect/start`, { body: {} });
    const body = await r.text();
    assert.equal(r.status, 502);
    assert.deepEqual(JSON.parse(body), { error: 'stripe_unavailable' });
    assert.ok(!logs.join('\n').includes('SECRET'));
    reset();
    stripeBehavior.link = () => ({ url: 'https://evil.example/phish' });
    const r2 = await req(srv, 'POST', `/api/projects/${PID}/stripe-connect/start`, { body: {} });
    assert.deepEqual([r2.status, await r2.json()], [502, { error: 'stripe_unavailable' }]);
});

test('secrets list with Connect on: connect status, ready only when charges are enabled, no Stripe key rows unless a key is stored', async () => {
    reset();
    let s = await (await req(srv, 'GET', `/api/projects/${PID}/secrets`)).json();
    assert.deepEqual(s.pay.connect, { connected: false, chargesEnabled: false, detailsSubmitted: false, livemode: false });
    assert.equal(s.pay.ready, false);
    assert.equal(s.pay.failedCheckouts7d, 4);
    assert.deepEqual(s.required, []);
    // pending: refreshed from Stripe on read, and the new status is written to every app
    known.add(PID); for (const a of [PID, 'prev-11111111', 'my-app']) conns.set(a, { accountId: 'acct_P1', livemode: false, chargesEnabled: false, detailsSubmitted: false });
    stripeBehavior.retrieve = (id) => ({ id, charges_enabled: true, details_submitted: true });
    s = await (await req(srv, 'GET', `/api/projects/${PID}/secrets`)).json();
    assert.deepEqual(s.pay.connect, { connected: true, chargesEnabled: true, detailsSubmitted: true, livemode: false });
    assert.equal(s.pay.ready, true);
    assert.equal(conns.get('my-app').chargesEnabled, true);
    // connected: no Stripe call on read
    scalls.length = 0;
    await req(srv, 'GET', `/api/projects/${PID}/secrets`);
    assert.equal(scalls.length, 0);
    // a creator who already uses the manual key keeps the key rows and counts as ready
    reset(); secretsList = [{ name: 'STRIPE_SECRET_KEY', updatedAt: 't' }];
    s = await (await req(srv, 'GET', `/api/projects/${PID}/secrets`)).json();
    assert.equal(s.pay.ready, true);
    assert.deepEqual(s.required.map((x) => x.name), ['STRIPE_SECRET_KEY', 'STRIPE_WEBHOOK_SECRET']);
});

test('a failed refresh still answers with the stored status', async () => {
    reset();
    known.add(PID); conns.set(PID, { accountId: 'acct_P2', livemode: false, chargesEnabled: false, detailsSubmitted: false });
    stripeBehavior.retrieve = () => { throw Object.assign(new Error('down'), { type: 'StripeConnectionError' }); };
    const r = await req(srv, 'GET', `/api/projects/${PID}/secrets`);
    assert.equal(r.status, 200);
    assert.equal((await r.json()).pay.connect.connected, true);
});

test('disconnect: removes the connection from the project and both subdomain apps and revokes access; harmless when nothing is connected', async () => {
    reset();
    known.add(PID); for (const a of [PID, 'prev-11111111', 'my-app']) conns.set(a, { accountId: 'acct_D1', livemode: false, chargesEnabled: true, detailsSubmitted: true });
    const r = await req(srv, 'DELETE', `/api/projects/${PID}/stripe-connect`);
    assert.equal(r.status, 204);
    assert.equal(conns.size, 0);
    assert.deepEqual(scalls, [['deauthorize', { client_id: 'ca_FAKE', stripe_user_id: 'acct_D1' }]]);
    reset();
    assert.equal((await req(srv, 'DELETE', `/api/projects/${PID2}/stripe-connect`)).status, 204);
    assert.equal(scalls.length, 0);
});

test('return page: web is redirected to the project page; Android gets a plain page; bad ids are 404', async () => {
    let r = await fetch(`${srv.base}/api/stripe-connect/return/${PID}?client=web&step=return`, { redirect: 'manual' });
    assert.deepEqual([r.status, r.headers.get('location')], [302, `https://web.example.test/project/${PID}?stripe=return`]);
    r = await fetch(`${srv.base}/api/stripe-connect/return/${PID}?step=refresh&next=https://evil.example`, { redirect: 'manual' });
    assert.equal(r.headers.get('location'), `https://web.example.test/project/${PID}?stripe=refresh`);
    r = await fetch(`${srv.base}/api/stripe-connect/return/${PID}?client=android`);
    assert.equal(r.status, 200);
    assert.match(await r.text(), /go back to the VibeBuild app/);
    assert.equal((await fetch(`${srv.base}/api/stripe-connect/return/..%2Fevil`, { redirect: 'manual' })).status, 404);
});
