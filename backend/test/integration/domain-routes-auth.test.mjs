import '../helpers/env.mjs';
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import { listen } from '../helpers/http.mjs';
import { stubSupabase, eqOf } from '../helpers/supabaseStub.mjs';

const { supabase } = await import('../../config/database.js');
const RECORD = {
    id: 'row-1', deployment_id: 'dep-1', user_id: 'owner-1', domain: 'www.shop.example', verification_token: 'vibe-verify-abc',
    verification_status: 'pending', ssl_certificate_id: null, last_checked_at: null, created_at: '2026-11-20T00:00:00Z', deployments: { subdomain: 'my-app' },
};
stubSupabase(supabase, (q) => {
    // Accounts: owner-1 and other-2 are real (email on file); device-9 is an anonymous device id.
    if (q.table === 'users') {
        const id = eqOf(q, 'user_id');
        return { data: id === 'device-9' ? { email: null } : { email: `${id}@example.com` }, error: null };
    }
    if (q.table === 'deployments') return { data: { id: 'dep-1', subdomain: 'my-app' }, error: null };
    if (q.table === 'custom_domains' && q.op === 'select') return eqOf(q, 'user_id') === 'owner-1' ? { data: RECORD, error: null } : { data: null, error: null };
    return { data: null, error: null };
});
const { default: router } = await import('../../routes/domains.routes.js');

let srv;
before(async () => {
    const app = express();
    app.use(express.json());
    app.locals.verifyUser = async (req) => ({ 'Bearer tok-owner': 'owner-1', 'Bearer tok-other': 'other-2' })[req.headers.authorization] || null;
    app.use('/api/domains', router);
    srv = await listen(app);
    process.env.CUSTOM_DOMAINS_V2 = '1';
});
after(async () => { delete process.env.CUSTOM_DOMAINS_V2; await srv.close(); });

const call = (method, path, { token, body } = {}) => fetch(`${srv.base}/api/domains/${path}`, {
    method,
    headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) },
    body: body ? JSON.stringify(body) : undefined,
});
const quiet = async (fn) => { const e = console.error; console.error = () => {}; try { return await fn(); } finally { console.error = e; } };

// One entry per route: how to call it for a given user id.
const routes = {
    add: (userId, token) => call('POST', 'dep-1/add', { token, body: { userId, domain: 'www.shop.example' } }),
    verify: (userId, token) => call('POST', 'dep-1/verify', { token, body: { userId } }),
    status: (userId, token) => call('GET', `dep-1?userId=${userId}`, { token }),
    check: (userId, token) => call('GET', `dep-1/check?userId=${userId}`, { token }),
    remove: (userId, token) => call('DELETE', 'dep-1', { token, body: { userId } }),
};

for (const [name, run] of Object.entries(routes)) {
    test(`domain route ${name}: a real account without a token gets 401`, async () => {
        const r = await quiet(() => run('owner-1', undefined));
        assert.equal(r.status, 401);
        assert.equal((await r.json()).code, 'auth_required');
    });

    test(`domain route ${name}: another account's token gets 403`, async () => {
        const r = await quiet(() => run('owner-1', 'tok-other'));
        assert.equal(r.status, 403);
        assert.equal((await r.json()).code, 'identity_mismatch');
    });

    test(`domain route ${name}: a user id in the request cannot stand in for the signed-in one`, async () => {
        // the token is owner-1's; the request names other-2
        const r = await quiet(() => run('other-2', 'tok-owner'));
        assert.equal(r.status, 403);
    });

    test(`domain route ${name}: the matching token is accepted`, async () => {
        const r = await quiet(() => run('owner-1', 'tok-owner'));
        assert.ok(![401, 403].includes(r.status), `status ${r.status}`);
    });
}

test('domain status with the matching token returns the record', async () => {
    const r = await quiet(() => routes.status('owner-1', 'tok-owner'));
    assert.equal(r.status, 200);
    const body = await r.json();
    assert.equal(body.hasDomain, true);
    assert.equal(body.status, 'pending');
});

test('domain routes: anonymous device ids keep working without a token, as on the project routes', async () => {
    const r = await quiet(() => routes.status('device-9', undefined));
    assert.equal(r.status, 200);
    assert.equal((await r.json()).hasDomain, false);
});

test('domain routes: a missing user id is still a 400, not a sign-in error', async () => {
    const r = await quiet(() => call('POST', 'dep-1/verify', { body: {} }));
    assert.equal(r.status, 400);
});

test('domain check route stays hidden while the reworked flow is off', async () => {
    delete process.env.CUSTOM_DOMAINS_V2;
    try {
        const r = await quiet(() => routes.check('owner-1', 'tok-owner'));
        assert.equal(r.status, 404);
    } finally { process.env.CUSTOM_DOMAINS_V2 = '1'; }
});
