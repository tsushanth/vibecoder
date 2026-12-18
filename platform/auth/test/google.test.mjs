// Google sign-in, with a fake Google token endpoint and in-memory stores (no network, no database).
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { createHash, randomBytes } from 'node:crypto';
import { createGoogleAuth, sealState, stateKey, openState, GOOGLE_REDIRECT_URI } from '../google.js';
import { createAuthService } from '../service.js';
import { createHandler } from '../../proxy-app/server.js';
import { memoryStore } from '../../vibe-proxy/limits.js';
import { loadConfig } from '../../proxy-app/config.js';

const MK = randomBytes(32).toString('hex');
const CID = '1234567890-abcdefg.apps.googleusercontent.com';
const SECRET = 'fake-client-secret-for-tests';
const APPS = { 'app-a': { enabled: true, domains: ['shop.example.com'] }, off: { enabled: false } };
const b64u = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
const jwt = (claims) => `${b64u({ alg: 'RS256' })}.${b64u(claims)}.sig`;

function memAuthStore() {
    const links = new Map(); const users = new Map(); const sessions = new Map();
    return {
        links,
        async addLink({ tokenHash, appId, email, expiresAt }) { links.set(tokenHash.toString('hex'), { appId, email, expiresAt, used: false }); },
        async consumeLink({ tokenHash, appId, now }) { const l = links.get(tokenHash.toString('hex')); if (!l || l.used || l.appId !== appId || l.expiresAt <= now) return null; l.used = true; return l.email; },
        async upsertUser({ appId, email }) { const k = `${appId} ${email}`; if (!users.has(k)) users.set(k, `u${users.size + 1}`); return users.get(k); },
        async createSession({ jti, appId, userId, expiresAt }) { sessions.set(jti, { appId, userId, expiresAt }); },
        async activeSession({ jti, appId, now }) { const s = sessions.get(jti); if (!s || s.appId !== appId || s.expiresAt <= now) return null; const email = [...users].find(([, id]) => id === s.userId)[0].split(' ')[1]; return { userId: s.userId, email }; },
    };
}

function setup(o = {}) {
    let clock = Date.UTC(2026, 11, 16, 12);
    const now = () => clock;
    const authStore = memAuthStore();
    const calls = [];
    let claims = (nonce) => ({ iss: 'https://accounts.google.com', aud: CID, exp: Math.floor(clock / 1000) + 600, nonce, email: 'Ann@Example.com', email_verified: true, ...(o.claims || {}) });
    let lastNonce = null;
    const fetchImpl = async (url, init) => {
        calls.push({ url: String(url), body: new URLSearchParams(init.body) });
        if (o.tokenStatus) return new Response('{"error":"invalid_grant"}', { status: o.tokenStatus });
        return new Response(JSON.stringify({ id_token: jwt(claims(lastNonce)), access_token: 'fake-access' }), { status: 200, headers: { 'content-type': 'application/json' } });
    };
    const g = createGoogleAuth({ enabled: o.enabled ?? true, clientId: CID, clientSecret: SECRET, masterKey: MK, appStore: { get: async (id) => APPS[id] || null }, authStore, limiterStore: memoryStore({ now }), baseDomain: 'vibebuild.cc', fetchImpl, now, limits: o.limits });
    const run = async (path) => g.handle({ method: 'GET' }, new URL(path, 'https://vibe-proxy.vibebuild.cc'), '1.2.3.4');
    const start = async (ret = 'https://app-a.vibebuild.cc/tasks?x=1#top') => {
        const r = await run(`/app-a/auth/google/start?return=${encodeURIComponent(ret)}`);
        if (r.status !== 302) return { r };
        const u = new URL(r.headers.location);
        lastNonce = u.searchParams.get('nonce');
        return { r, u, state: u.searchParams.get('state') };
    };
    const svc = createAuthService({ store: authStore, limiterStore: memoryStore({ now }), mailer: {}, linkFor: () => '', masterKey: MK, now });
    return { g, run, start, calls, authStore, svc, tick: (ms) => { clock += ms; }, setClaims: (f) => { claims = f; }, setNonce: (n) => { lastNonce = n; } };
}
const backParam = (r, name) => new URL(r.headers.location).searchParams.get(name);

test('start redirects to Google with the fixed redirect URI, openid email, select_account, PKCE S256 and an opaque state', async () => {
    const s = setup();
    const { r, u, state } = await s.start();
    assert.equal(r.status, 302);
    assert.equal(u.origin + u.pathname, 'https://accounts.google.com/o/oauth2/v2/auth');
    assert.equal(u.searchParams.get('client_id'), CID);
    assert.equal(u.searchParams.get('redirect_uri'), GOOGLE_REDIRECT_URI);
    assert.equal(u.searchParams.get('scope'), 'openid email');
    assert.equal(u.searchParams.get('prompt'), 'select_account');
    assert.equal(u.searchParams.get('code_challenge_method'), 'S256');
    assert.equal(u.searchParams.get('response_type'), 'code');
    assert.ok(!state.includes('app-a') && !Buffer.from(state, 'base64url').toString('latin1').includes('app-a'), 'the state is sealed, not readable');
    assert.ok(!r.headers.location.includes(SECRET));
});

test('happy path: callback exchanges the code, checks the claims and returns a vibe_login token that signs the person in once', async () => {
    const s = setup();
    const { u, state } = await s.start();
    const cb = await s.run(`/auth/google/callback?code=4%2Fabc&state=${state}`);
    assert.equal(cb.status, 302);
    const back = new URL(cb.headers.location);
    assert.equal(back.origin + back.pathname, 'https://app-a.vibebuild.cc/tasks');
    assert.equal(back.searchParams.get('x'), '1'); assert.equal(back.hash, '#top');
    const token = back.searchParams.get('vibe_login');
    assert.match(token, /^[A-Za-z0-9_-]{43}$/);
    // token exchange: code, secret, redirect uri and the PKCE verifier matching the challenge
    const body = s.calls[0].body;
    assert.equal(s.calls[0].url, 'https://oauth2.googleapis.com/token');
    assert.equal(body.get('code'), '4/abc'); assert.equal(body.get('client_secret'), SECRET); assert.equal(body.get('redirect_uri'), GOOGLE_REDIRECT_URI);
    assert.equal(createHash('sha256').update(body.get('code_verifier')).digest('base64url'), u.searchParams.get('code_challenge'));
    // only a hash of the token is stored
    assert.ok(![...s.authStore.links.keys()].some((k) => k.includes(token)));
    const c = await s.svc.consumeLink({ appId: 'app-a', token });
    assert.equal(c.ok, true); assert.equal(c.user.email, 'ann@example.com');
    assert.equal((await s.svc.verifySession({ appId: 'app-a', token: c.token })).ok, true);
    assert.equal((await s.svc.consumeLink({ appId: 'app-a', token })).ok, false, 'works once');
    assert.equal((await s.svc.consumeLink({ appId: 'app-b', token })).ok, false);
});

test('the login link expires after 2 minutes', async () => {
    const s = setup();
    const { state } = await s.start();
    const token = backParam(await s.run(`/auth/google/callback?code=c&state=${state}`), 'vibe_login');
    s.tick(121_000);
    assert.equal((await s.svc.consumeLink({ appId: 'app-a', token })).ok, false);
});

test('custom domain return urls are allowed', async () => {
    const s = setup();
    const { r } = await s.start('https://shop.example.com/');
    assert.equal(r.status, 302);
});

test('wrong return origins are refused at start without redirecting', async () => {
    const s = setup();
    for (const ret of ['https://evil.example/', 'http://app-a.vibebuild.cc/', 'https://app-b.vibebuild.cc/', 'https://app-a.vibebuild.cc.evil.com/', 'https://u:p@app-a.vibebuild.cc/', 'https://app-a.vibebuild.cc:8443/', 'javascript:alert(1)', '', 'https://x.' + 'a'.repeat(3000)]) {
        const { r } = await s.start(ret);
        assert.equal(r.status, 400, ret); assert.equal(r.headers.location, undefined);
    }
    assert.equal((await s.run('/nope/auth/google/start?return=https://nope.vibebuild.cc/')).status, 404);
});

test('a disabled app goes back with app_disabled', async () => {
    const s = setup();
    const r = await s.run(`/off/auth/google/start?return=${encodeURIComponent('https://off.vibebuild.cc/')}`);
    assert.equal(r.status, 302); assert.equal(backParam(r, 'vibe_login_error'), 'app_disabled');
});

test('a tampered or foreign state is refused with a page, never a redirect', async () => {
    const s = setup();
    const { state } = await s.start();
    const flip = state.slice(0, 30) + (state[30] === 'A' ? 'B' : 'A') + state.slice(31);
    for (const st of [flip, 'x', '', sealState(stateKey(randomBytes(32).toString('hex')), { a: 'app-a', r: 'https://evil.example/', n: 'n', v: 'v', e: Date.now() * 2 })]) {
        const r = await s.run(`/auth/google/callback?code=c&state=${encodeURIComponent(st)}`);
        assert.equal(r.status, 400); assert.equal(r.headers.location, undefined);
    }
    // a state sealed with OUR key but pointing elsewhere is still refused (return is re-checked)
    const forged = sealState(stateKey(MK), { a: 'app-a', r: 'https://evil.example/', n: 'n', v: 'v', e: Date.UTC(2030, 0, 1) });
    assert.equal((await s.run(`/auth/google/callback?code=c&state=${forged}`)).status, 400);
    assert.equal(s.calls.length, 0);
});

test('an expired state goes back with expired and never calls Google', async () => {
    const s = setup();
    const { state } = await s.start();
    s.tick(10 * 60_000 + 1);
    const r = await s.run(`/auth/google/callback?code=c&state=${state}`);
    assert.equal(backParam(r, 'vibe_login_error'), 'expired'); assert.equal(backParam(r, 'vibe_login'), null);
    assert.equal(s.calls.length, 0);
});

test('Google errors and a failed token exchange go back with a code', async () => {
    let s = setup();
    let { state } = await s.start();
    assert.equal(backParam(await s.run(`/auth/google/callback?error=access_denied&state=${state}`), 'vibe_login_error'), 'cancelled');
    assert.equal(backParam(await s.run(`/auth/google/callback?state=${state}`), 'vibe_login_error'), 'google_failed');
    s = setup({ tokenStatus: 400 }); ({ state } = await s.start());
    assert.equal(backParam(await s.run(`/auth/google/callback?code=c&state=${state}`), 'vibe_login_error'), 'google_failed');
});

for (const [name, claims, code] of [
    ['wrong audience', { aud: '999-other.apps.googleusercontent.com' }, 'google_failed'],
    ['wrong issuer', { iss: 'https://evil.example' }, 'google_failed'],
    ['expired id_token', { exp: 1 }, 'google_failed'],
    ['unverified email', { email_verified: false }, 'email_not_verified'],
    ['missing email', { email: undefined }, 'google_failed'],
]) {
    test(`id_token check: ${name}`, async () => {
        const s = setup({ claims });
        const { state } = await s.start();
        const r = await s.run(`/auth/google/callback?code=c&state=${state}`);
        assert.equal(backParam(r, 'vibe_login_error'), code); assert.equal(backParam(r, 'vibe_login'), null);
        assert.equal(s.authStore.links.size, 0);
    });
}

test('id_token check: a nonce from another flow is refused', async () => {
    const s = setup();
    const { state } = await s.start();
    s.setNonce('someone-elses-nonce');
    const r = await s.run(`/auth/google/callback?code=c&state=${state}`);
    assert.equal(backParam(r, 'vibe_login_error'), 'google_failed'); assert.equal(s.authStore.links.size, 0);
});

test('start is rate-limited per IP', async () => {
    const s = setup({ limits: { startsPerIpPerHour: 2 } });
    assert.equal((await s.start()).r.status, 302);
    assert.equal((await s.start()).r.status, 302);
    assert.equal((await s.start()).r.status, 429);
});

test('state round-trips and openState rejects junk', () => {
    const k = stateKey(MK);
    assert.deepEqual(openState(k, sealState(k, { a: 1 })), { a: 1 });
    assert.equal(openState(k, '!!!'), null);
});

// Over HTTP through the proxy handler
async function serve(googleAuth) {
    const handler = createHandler({ googleAuth, appStore: { get: async (id) => APPS[id] || null }, baseDomain: 'vibebuild.cc', log: () => {} });
    const server = http.createServer(handler);
    await new Promise((r) => server.listen(0, '127.0.0.1', r));
    const get = (p) => fetch(`http://127.0.0.1:${server.address().port}${p}`, { redirect: 'manual' });
    return { get, close: () => server.close() };
}

test('flag off: both routes answer 404 (handler present or absent)', async () => {
    for (const ga of [setup({ enabled: false }).g, undefined]) {
        const s = await serve(ga);
        assert.equal((await s.get('/x/auth/google/start?return=https://x.vibebuild.cc/')).status, 404);
        assert.equal((await s.get('/app-a/auth/google/start?return=https://app-a.vibebuild.cc/')).status, 404);
        assert.equal((await s.get('/auth/google/callback?code=c&state=s')).status, 404);
        s.close();
    }
});

test('flag on: the proxy serves the redirect with no-store', async () => {
    const s = await serve(setup().g);
    const r = await s.get(`/app-a/auth/google/start?return=${encodeURIComponent('https://app-a.vibebuild.cc/')}`);
    assert.equal(r.status, 302); assert.match(r.headers.get('location'), /^https:\/\/accounts\.google\.com\//);
    assert.equal(r.headers.get('cache-control'), 'no-store');
    s.close();
});

test('config: off by default, needs both client settings when on, keeps them out of JSON', () => {
    const base = { DATABASE_URL: 'postgres://x/y', VIBE_MASTER_KEY: MK, OPENROUTER_API_KEY: 'k', BASE_DOMAIN: 'vibebuild.cc', PROXY_ADMIN_TOKEN: 'a'.repeat(40) };
    assert.equal(loadConfig(base).googleAuthEnabled, false);
    assert.equal(loadConfig({ ...base, GOOGLE_AUTH_ENABLED: 'TRUE', GOOGLE_OAUTH_CLIENT_ID: CID }).googleAuthEnabled, false);
    assert.throws(() => loadConfig({ ...base, GOOGLE_AUTH_ENABLED: 'true' }), /GOOGLE_OAUTH_CLIENT_ID/);
    assert.throws(() => loadConfig({ ...base, GOOGLE_AUTH_ENABLED: 'true', GOOGLE_OAUTH_CLIENT_ID: CID }), /GOOGLE_OAUTH_CLIENT_SECRET/);
    assert.throws(() => loadConfig({ ...base, GOOGLE_AUTH_ENABLED: 'true', GOOGLE_OAUTH_CLIENT_ID: 'nope', GOOGLE_OAUTH_CLIENT_SECRET: SECRET }), /invalid setting GOOGLE_OAUTH_CLIENT_ID/);
    const c = loadConfig({ ...base, GOOGLE_AUTH_ENABLED: 'true', GOOGLE_OAUTH_CLIENT_ID: CID, GOOGLE_OAUTH_CLIENT_SECRET: SECRET });
    assert.equal(c.googleAuthEnabled, true); assert.deepEqual(c.secrets.google, { clientId: CID, clientSecret: SECRET });
    assert.ok(!JSON.stringify(c).includes(SECRET));
});
