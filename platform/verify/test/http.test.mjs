import './no-network.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { Readable } from 'node:stream';
import { createVerifyHttp, VERIFY_ROUTE } from '../http.js';
import { createLimiter } from '../../vibe-proxy/limits.js';
import { memoryStore, fakeAppStore } from './fakes.mjs';

const U1 = '11111111-1111-4111-8111-111111111111';
function mk({ svc, auth, apps = { 'app-a': { enabled: true, domains: ['shop.example.test'] }, 'app-off': { enabled: false, domains: [] } }, limiter } = {}) {
    const calls = [];
    const fakeSvc = svc === null ? undefined : svc || {
        async email(a) { calls.push(['email', a]); return a.address === 'cap' ? { ok: false, reason: 'verify_monthly_quota', retryAfterSec: 99, message: 'This app has used its free email checks for this month.' } : { ok: true, body: { verdict: 'ok', reason: 'deliverable' } }; },
        async find(a) { calls.push(['find', a]); return a.userId ? { ok: true, body: { address: 'info@acme.example.com', source_url: 'https://acme.example.com/', verdict: 'ok', reason: 'deliverable' } } : { ok: false, reason: 'unauthorized' }; },
        async report(a) { calls.push(['report', a]); return { ok: true, body: { ok: true } }; },
    };
    const lim = limiter || createLimiter({ store: memoryStore() });
    const authSvc = auth === null ? undefined : auth || { async verifySession({ token }) { return token === 'good.token' ? { ok: true, user: { id: U1, email: 'u@example.com' } } : { ok: false, reason: 'invalid' }; } };
    return { h: createVerifyHttp({ svc: fakeSvc, auth: authSvc, appStore: fakeAppStore(apps), limiter: lim, baseDomain: 'vibebuild.cc' }), calls };
}
const req = (method, body, headers = {}) => Object.assign(Readable.from(body === undefined ? [] : [Buffer.from(typeof body === 'string' ? body : JSON.stringify(body))]), { method, headers });
const url = (p) => new URL(`http://x${p}`);
const go = (t, path, { method = 'POST', body = {}, headers = {}, ip = '1.2.3.4' } = {}) => t.h.handle(req(method, body, headers), url(path), ip);
const parse = (r) => JSON.parse(r.body);

test('route table: only POST-able verify ops match; everything else is "not mine" (null) so the proxy carries on', async () => {
    assert.match('/app-a/verify/email', VERIFY_ROUTE); assert.match('/app-a/verify/find', VERIFY_ROUTE); assert.match('/app-a/verify/report', VERIFY_ROUTE);
    for (const p of ['/app-a/verify', '/app-a/verify/list', '/app-a/verify/export', '/app-a/verify/bulk', '/app-a/verify/email/x', '/Bad/verify/email', '/app-a/notify/me']) assert.doesNotMatch(p, VERIFY_ROUTE, p);
    const t = mk(); assert.equal(await go(t, '/app-a/notify/me'), null); assert.equal(await go(t, '/app-a/verify/export'), null);
});

test('M-3: feature off (no service): the handler answers null for EVERY path, so the proxy gives its ordinary 404 and meters nothing', async () => {
    const t = mk({ svc: null });
    for (const p of ['/app-a/verify/email', '/app-a/verify/find', '/app-a/verify/report', '/no-such-app-xyz/verify/email', '/app-a/verify/anything']) assert.equal(await go(t, p), null, p);
});

test('email: 200 with the verdict; the browser cannot choose who it is (body user ids are ignored) and anonymous callers are allowed', async () => {
    const t = mk();
    const r = await go(t, '/app-a/verify/email', { body: { address: 'info@example.com', userId: U1, user_id: U1 } });
    assert.equal(r.status, 200); assert.deepEqual(parse(r), { verdict: 'ok', reason: 'deliverable' });
    assert.deepEqual(t.calls[0], ['email', { appId: 'app-a', userId: null, ip: '1.2.3.4', address: 'info@example.com' }]);
    const s = await go(t, '/app-a/verify/email', { body: { address: 'info@example.com' }, headers: { authorization: 'Bearer good.token' } });
    assert.equal(t.calls[1][1].userId, U1); assert.equal(s.status, 200);
});

test('an invalid session token is 401 (the SDK then signs the user out); no token on find is 401 from the service', async () => {
    const t = mk();
    assert.equal((await go(t, '/app-a/verify/email', { headers: { authorization: 'Bearer bad' } })).status, 401);
    const r = await go(t, '/app-a/verify/find', { body: { business: 'Acme', country: 'NZ' } });
    assert.equal(r.status, 401); assert.deepEqual(parse(r), { error: 'unauthorized' });
    const ok = await go(t, '/app-a/verify/find', { body: { business: 'Acme', country: 'NZ', website: 'acme.example.com', to: 'x@y.test' }, headers: { authorization: 'Bearer good.token' } });
    assert.equal(ok.status, 200); assert.equal(parse(ok).address, 'info@acme.example.com');
    assert.deepEqual(t.calls.at(-1)[1].input, { business: 'Acme', country: 'NZ', website: 'acme.example.com' });        // only the three known fields are passed on
    assert.equal(mk({ auth: null }).h && (await go(mk({ auth: null }), '/app-a/verify/email', { headers: { authorization: 'Bearer good.token' } })).status, 200); // no auth service: anonymous
});

test('a 429 from a cap carries the plain sentence, the code and Retry-After; nothing sent is echoed', async () => {
    const t = mk();
    const r = await go(t, '/app-a/verify/email', { body: { address: 'cap' } });
    assert.equal(r.status, 429); assert.equal(r.headers['retry-after'], '99');
    assert.deepEqual(parse(r), { error: 'verify_monthly_quota', message: 'This app has used its free email checks for this month.' });
});

test('status mapping for every service refusal', async () => {
    const reasons = { invalid_input: 400, unauthorized: 401, creator_not_verified: 403, app_disabled: 403, unknown_app: 404, verify_rate_limited_ip: 429, verify_rate_limited_user: 429, verify_request_cap: 429, find_daily_cap: 429, find_monthly_quota: 429, verify_monthly_quota: 429, unavailable: 503, something_new: 500 };
    for (const [reason, status] of Object.entries(reasons)) {
        const t = mk({ svc: { email: async () => ({ ok: false, reason, detail: reason === 'invalid_input' ? 'business' : undefined }) } });
        const r = await go(t, '/app-a/verify/email'); assert.equal(r.status, status, reason); assert.equal(parse(r).error, reason);
    }
});

test('origin rules match the other app routes: the app\'s own host or its custom domains only, https only', async () => {
    const t = mk();
    const good = await go(t, '/app-a/verify/email', { headers: { origin: 'https://app-a.vibebuild.cc' } });
    assert.equal(good.status, 200); assert.equal(good.headers['access-control-allow-origin'], 'https://app-a.vibebuild.cc');
    assert.equal((await go(t, '/app-a/verify/email', { headers: { origin: 'https://shop.example.test' } })).status, 200);
    for (const origin of ['https://evil.test', 'http://app-a.vibebuild.cc', 'https://app-b.vibebuild.cc', 'null']) assert.equal((await go(t, '/app-a/verify/email', { headers: { origin } })).status, 403, origin);
    const pre = await go(t, '/app-a/verify/email', { method: 'OPTIONS', body: undefined, headers: { origin: 'https://app-a.vibebuild.cc' } });
    assert.equal(pre.status, 204); assert.equal(pre.headers['access-control-allow-methods'], 'POST');
    assert.equal((await go(t, '/app-a/verify/email', { method: 'OPTIONS', body: undefined, headers: { origin: 'https://evil.test' } })).status, 403);
    assert.equal((await go(t, '/app-a/verify/email', { method: 'GET', body: undefined })).status, 405);
});

test('unknown and disabled apps; the existing guard (per-address window, kill switch) runs first', async () => {
    const t = mk();
    assert.equal((await go(t, '/nope/verify/email')).status, 404);
    assert.equal((await go(t, '/app-off/verify/email')).status, 403);
    const store = memoryStore(); await store.set('kill:app-a', 1, 0);
    const killed = mk({ limiter: createLimiter({ store }) });
    assert.equal((await go(killed, '/app-a/verify/email')).status, 403);
    const tight = mk({ limiter: createLimiter({ store: memoryStore(), perIpPerMin: 2 }) });
    await go(tight, '/app-a/verify/email'); await go(tight, '/app-a/verify/email');
    const r = await go(tight, '/app-a/verify/email'); assert.equal(r.status, 429); assert.equal(parse(r).error, 'rate_limited_ip'); assert.ok(r.headers['retry-after']);
    assert.equal(tight.calls.length, 2, 'the service was not reached once the guard refused');
});

test('bad bodies: not JSON, not an object, too large', async () => {
    const t = mk();
    assert.equal((await go(t, '/app-a/verify/email', { body: 'not json' })).status, 400);
    assert.equal((await go(t, '/app-a/verify/email', { body: '[1]' })).status, 400);
    assert.equal((await go(t, '/app-a/verify/email', { body: { address: 'x'.repeat(5000) } })).status, 413);
    assert.equal(t.calls.length, 0);
});

test('report routes to the service', async () => {
    const t = mk();
    const r = await go(t, '/app-a/verify/report', { body: { address: 'info@example.com', outcome: 'bounced' } });
    assert.deepEqual(parse(r), { ok: true }); assert.deepEqual(t.calls[0], ['report', { appId: 'app-a', userId: null, ip: '1.2.3.4', address: 'info@example.com', outcome: 'bounced' }]);
});
