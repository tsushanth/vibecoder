import '../helpers/env.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import { createHmac } from 'node:crypto';
import { listen } from '../helpers/http.mjs';
import { createReturnMailRouter } from '../../routes/returnMail.routes.js';
import { signUnsubscribe, signClick } from '../../lib/returnMailToken.js';

const SECRET = 'test-secret-not-for-production-0123456789';
const U = '11111111-2222-3333-4444-555555555551';
const P = '0a1b2c3d-1111-2222-3333-444455556661';
const KEY = Buffer.from('0123456789abcdef0123456789abcdef');
const WH = `whsec_${KEY.toString('base64')}`;

async function serve({ env = { RETURN_MAIL_SECRET: SECRET, RETURN_MAIL_WEBHOOK_SECRET: WH, WEB_APP_URL: 'https://app.vibebuild.cc' }, service = {} } = {}) {
    const calls = [];
    const svc = {
        unsubscribe: async (id) => { calls.push(['unsubscribe', id]); return { ok: true }; },
        click: (token, o) => { calls.push(['click', o.userAgent]); return token === 'good' ? { ok: true, location: 'https://app.vibebuild.cc/project/x?vb_via=lapsed_edit' } : { ok: false }; },
        handleProviderEvent: async (e) => { calls.push(['event', e?.type]); return { handled: true }; },
        ...service,
    };
    const app = express();
    app.use((req, res, next) => (req.originalUrl === '/api/return-mail/webhook' ? next() : express.json()(req, res, next))); // as in server.js
    app.use('/api/return-mail', createReturnMailRouter({ service: svc, env }));
    const s = await listen(app);
    const get = (p, init = {}) => fetch(`${s.base}${p}`, { redirect: 'manual', ...init });
    return { calls, get, base: s.base, close: s.close };
}

test('not configured (no signing secret): every route falls through exactly as if it did not exist', async () => {
    const s = await serve({ env: {} });
    try {
        for (const [m, p] of [['GET', '/api/return-mail/unsubscribe?t=x'], ['POST', '/api/return-mail/unsubscribe?t=x'], ['GET', '/api/return-mail/c/good'], ['POST', '/api/return-mail/webhook']]) {
            const r = await s.get(p, { method: m });
            assert.equal(r.status, 404, `${m} ${p}`);
        }
        assert.deepEqual(s.calls, []);
    } finally { await s.close(); }
});

test('unsubscribe: GET only shows a confirmation (a mail scanner must not unsubscribe anyone); POST does it, as one-click clients send it', async () => {
    const s = await serve();
    try {
        const t = signUnsubscribe(SECRET, U);
        const page = await s.get(`/api/return-mail/unsubscribe?t=${t}`);
        assert.equal(page.status, 200);
        assert.match(page.headers.get('cache-control'), /no-store/);
        assert.match(page.headers.get('content-type'), /text\/html/);
        const html = await page.text();
        assert.match(html, /<form method="post" action="\/api\/return-mail\/unsubscribe\?t=/);
        assert.equal(html.includes('@'), false, 'no address on the page');
        assert.deepEqual(s.calls, []);
        const one = await s.get(`/api/return-mail/unsubscribe?t=${t}`, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: 'List-Unsubscribe=One-Click' });
        assert.equal(one.status, 200);
        assert.deepEqual(s.calls, [['unsubscribe', U]]);
        for (const bad of ['', 'junk', signClick(SECRET, { userId: U, campaign: 'lapsed_edit', dest: 'home' })]) {
            assert.equal((await s.get(`/api/return-mail/unsubscribe?t=${bad}`)).status, 400);
            assert.equal((await s.get(`/api/return-mail/unsubscribe?t=${bad}`, { method: 'POST' })).status, 400);
        }
        assert.equal(s.calls.length, 1);
    } finally { await s.close(); }
});

test('unsubscribe: a storage failure is a 503, never "you are unsubscribed"', async () => {
    const s = await serve({ service: { unsubscribe: async () => ({ ok: false }) } });
    try {
        const r = await s.get(`/api/return-mail/unsubscribe?t=${signUnsubscribe(SECRET, U)}`, { method: 'POST' });
        assert.equal(r.status, 503);
        assert.equal((await r.text()).includes('unsubscribed'), false);
    } finally { await s.close(); }
});

test('tracked link: redirects to the app, passes the user agent for scanner filtering, and a bad link goes to the home page without recording', async () => {
    const s = await serve();
    try {
        const r = await s.get('/api/return-mail/c/good', { headers: { 'user-agent': 'Mozilla/5.0 Chrome/130' } });
        assert.equal(r.status, 302);
        assert.equal(r.headers.get('location'), 'https://app.vibebuild.cc/project/x?vb_via=lapsed_edit');
        assert.match(r.headers.get('cache-control'), /no-store/);
        assert.equal(r.headers.get('referrer-policy'), 'no-referrer');
        assert.deepEqual(s.calls, [['click', 'Mozilla/5.0 Chrome/130']]);
        const head = await s.get('/api/return-mail/c/good', { method: 'HEAD', headers: { 'user-agent': 'Mozilla/5.0 Chrome/130' } });
        assert.equal(head.status, 302);
        assert.deepEqual(s.calls[1], ['click', ''], 'a HEAD request is never counted as a person');
        const bad = await s.get('/api/return-mail/c/forged');
        assert.equal(bad.status, 302);
        assert.equal(bad.headers.get('location'), 'https://app.vibebuild.cc/');
    } finally { await s.close(); }
});

function signed(body, { ts = Math.floor(Date.now() / 1000), id = 'msg_1', key = KEY } = {}) {
    return { 'content-type': 'application/json', 'svix-id': id, 'svix-timestamp': String(ts), 'svix-signature': `v1,${createHmac('sha256', key).update(`${id}.${ts}.${body}`).digest('base64')}` };
}

test('webhook: only a correctly signed payload is acted on; the signature covers the exact bytes', async () => {
    const s = await serve();
    try {
        const body = JSON.stringify({ type: 'email.bounced', data: { to: ['a@example.com'] } });
        const ok = await s.get('/api/return-mail/webhook', { method: 'POST', headers: signed(body), body });
        assert.equal(ok.status, 200);
        assert.deepEqual(s.calls, [['event', 'email.bounced']]);
        const tampered = await s.get('/api/return-mail/webhook', { method: 'POST', headers: signed(body), body: body.replace('a@', 'b@') });
        assert.equal(tampered.status, 401);
        const unsigned = await s.get('/api/return-mail/webhook', { method: 'POST', headers: { 'content-type': 'application/json' }, body });
        assert.equal(unsigned.status, 401);
        const stale = await s.get('/api/return-mail/webhook', { method: 'POST', headers: signed(body, { ts: Math.floor(Date.now() / 1000) - 3600 }), body });
        assert.equal(stale.status, 401);
        const notJson = '{not json';
        assert.equal((await s.get('/api/return-mail/webhook', { method: 'POST', headers: signed(notJson), body: notJson })).status, 400);
        assert.equal(s.calls.length, 1);
    } finally { await s.close(); }
});

test('webhook: without its own secret the route does not exist, even if the signing secret does', async () => {
    const s = await serve({ env: { RETURN_MAIL_SECRET: SECRET } });
    try {
        const body = '{}';
        assert.equal((await s.get('/api/return-mail/webhook', { method: 'POST', headers: signed(body), body })).status, 404);
    } finally { await s.close(); }
});
