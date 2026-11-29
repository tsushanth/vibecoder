import test from 'node:test';
import assert from 'node:assert/strict';
import { creatorIsVerified, applyVerifyUnlock, syncVerifyUnlockForUser, verifyFlagOn } from '../../services/verifyUnlock.js';
import { createProxyAdmin } from '../../services/proxyAdmin.js';
import { startTierSweep } from '../../services/tierSync.js';

const quiet = () => { const l = []; return { l, log: (m) => l.push(m) }; };
const admin = (state = {}) => { const calls = []; return { calls, configured: true,
    getVerify: async (a) => { calls.push(['get', a]); if (state.getErr) throw state.getErr; return { unlocked: state.unlocked === true }; },
    setVerify: async (a, s) => { calls.push(['set', a, s]); if (state.setErr) throw state.setErr; } }; };
const sb = ({ apps = [{ subdomain: 'my-app' }], user = { email_confirmed_at: '2026-11-01T00:00:00Z' }, appsErr, userErr } = {}) => ({
    from: () => ({ select: () => ({ eq: () => ({ eq: async () => ({ data: apps, error: appsErr ?? null }) }) }) }),
    auth: { admin: { getUserById: async () => ({ data: { user }, error: userErr ?? null }) } },
});

test('the flag is exactly "true"', () => {
    assert.equal(verifyFlagOn({ VIBE_VERIFY_ENABLED: 'true' }), true);
    for (const v of [undefined, '', '1', 'TRUE', 'on', 'false']) assert.equal(verifyFlagOn({ VIBE_VERIFY_ENABLED: v }), false, String(v));
});

test('a creator is verified by a confirmed email or a confirmed phone, never by an anonymous or unconfirmed account', () => {
    assert.equal(creatorIsVerified({ email_confirmed_at: '2026-11-01' }), true);
    assert.equal(creatorIsVerified({ phone_confirmed_at: '2026-11-01' }), true);
    for (const u of [null, undefined, 'x', {}, { email: 'a@example.com' }, { email_confirmed_at: null, phone_confirmed_at: null }, { is_anonymous: true, email_confirmed_at: 'x' }, { app_metadata: { provider: 'anonymous' }, phone_confirmed_at: 'x' }]) assert.equal(creatorIsVerified(u), false, JSON.stringify(u));
});

test('applyVerifyUnlock sets the unlock only when it differs, locks again when the creator is not verified, never throws', async () => {
    let a = admin(); assert.equal(await applyVerifyUnlock(a, 'my-app', true, quiet().log), 'applied'); assert.deepEqual(a.calls[1], ['set', 'my-app', { unlocked: true }]);
    a = admin({ unlocked: true }); assert.equal(await applyVerifyUnlock(a, 'my-app', true, quiet().log), 'unchanged'); assert.equal(a.calls.length, 1);
    a = admin({ unlocked: true }); assert.equal(await applyVerifyUnlock(a, 'my-app', false, quiet().log), 'applied'); assert.deepEqual(a.calls[1], ['set', 'my-app', { unlocked: false }]);
    a = admin({ unlocked: false }); assert.equal(await applyVerifyUnlock(a, 'my-app', false, quiet().log), 'unchanged');
    for (const [adm, sub] of [[null, 'my-app'], [{ configured: false }, 'my-app'], [admin(), 'BAD SUB'], [admin(), 5]]) assert.equal(await applyVerifyUnlock(adm, sub, true, quiet().log), 'skipped');
    assert.equal(await applyVerifyUnlock(admin({ getErr: Object.assign(new Error('x'), { code: 'unknown_app' }) }), 'my-app', true, quiet().log), 'skipped');
    assert.equal(await applyVerifyUnlock(admin({ getErr: Object.assign(new Error('x'), { status: 404, code: 'not_found' }) }), 'my-app', true, quiet().log), 'skipped');
    const q = quiet(); assert.equal(await applyVerifyUnlock(admin({ setErr: Object.assign(new Error('secret detail'), { code: 'http_500' }) }), 'my-app', true, q.log), 'failed');
    assert.ok(q.l.every((m) => /code=http_500/.test(m) && !/secret detail/.test(m)));
});

test('syncVerifyUnlockForUser: off by default (no Supabase or proxy call at all), on only with the flag', async () => {
    const a = admin(); let touched = 0;
    const spy = { from: () => { touched++; throw new Error('must not be called'); }, auth: { admin: { getUserById: () => { touched++; } } } };
    assert.deepEqual(await syncVerifyUnlockForUser({ supabase: spy, proxyAdmin: a, userId: 'u1', env: {}, log: quiet().log }), { applied: 0 });
    assert.equal(touched, 0); assert.equal(a.calls.length, 0);
    assert.deepEqual(await syncVerifyUnlockForUser({ supabase: sb(), proxyAdmin: a, userId: 'u1', env: { VIBE_VERIFY_ENABLED: 'true' }, log: quiet().log }), { applied: 1 });
    assert.deepEqual(a.calls[1], ['set', 'my-app', { unlocked: true }]);
});

test('syncVerifyUnlockForUser: an unverified creator stays locked; failures are logged by code and return zero', async () => {
    const env = { VIBE_VERIFY_ENABLED: 'true' };
    let a = admin({ unlocked: true });
    assert.deepEqual(await syncVerifyUnlockForUser({ supabase: sb({ user: { email: 'a@example.com' } }), proxyAdmin: a, userId: 'u1', env, log: quiet().log }), { applied: 1 }); assert.deepEqual(a.calls[1], ['set', 'my-app', { unlocked: false }]);
    a = admin(); assert.deepEqual(await syncVerifyUnlockForUser({ supabase: sb({ apps: [] }), proxyAdmin: a, userId: 'u1', env, log: quiet().log }), { applied: 0 }); assert.equal(a.calls.length, 0);
    for (const s of [sb({ appsErr: { code: '42P01' } }), sb({ userErr: { code: 'x' } })]) { const q = quiet(); assert.deepEqual(await syncVerifyUnlockForUser({ supabase: s, proxyAdmin: admin(), userId: 'u1', env, log: q.log }), { applied: 0 }); assert.equal(q.l.length, 1); }
    assert.deepEqual(await syncVerifyUnlockForUser({ supabase: sb(), proxyAdmin: { configured: false }, userId: 'u1', env, log: quiet().log }), { applied: 0 });
    assert.deepEqual(await syncVerifyUnlockForUser({ supabase: sb(), proxyAdmin: admin(), userId: '', env, log: quiet().log }), { applied: 0 });
});

test('the proxy admin client has getVerify and setVerify on the verify route with the admin token', async () => {
    const calls = [];
    const fetchImpl = async (url, init) => { calls.push({ url: String(url), method: init.method, body: init.body ? JSON.parse(init.body) : undefined }); return new Response(JSON.stringify({ unlocked: true }), { status: 200, headers: { 'content-type': 'application/json' } }); };
    const p = createProxyAdmin({ baseUrl: 'https://proxy.test', token: 'admin-token-' + 'x'.repeat(40), fetchImpl });
    await p.getVerify('my-app'); await p.setVerify('my-app', { unlocked: true });
    assert.deepEqual(calls.map((c) => [c.method, c.url, c.body]), [['GET', 'https://proxy.test/admin/apps/my-app/verify', undefined], ['POST', 'https://proxy.test/admin/apps/my-app/verify', { unlocked: true }]]);
});

test('the periodic sweep does not touch verify while the flag is off (the existing behaviour is unchanged)', async () => {
    delete process.env.VIBE_VERIFY_ENABLED;
    let adminCalls = 0;
    const supabase = { from: (t) => ({ select: () => (t === 'user_subscriptions' ? { in: async () => ({ data: [], error: null }) } : { eq: async () => ({ data: [{ user_id: 'u1' }], error: null }) }) }), auth: { admin: { getUserById: () => { adminCalls++; } } } };
    const proxyAdmin = { configured: true, getLimits: async () => ({ defaults: {}, overrides: {} }), setLimits: async () => {}, getVerify: () => { adminCalls++; }, setVerify: () => { adminCalls++; } };
    const sweep = startTierSweep({ supabase, proxyAdmin, getStatus: async () => ({ tier: 'free' }), intervalMs: 0 });
    await sweep.runOnce(); sweep.stop();
    assert.equal(adminCalls, 0);
});
