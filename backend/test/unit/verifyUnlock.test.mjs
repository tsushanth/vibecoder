import test from 'node:test';
import assert from 'node:assert/strict';
import { creatorIsVerified, applyVerifyState, syncVerifyForDeploy, syncVerifyUnlockForUser, verifyFlagOn, bundleUsesVerify } from '../../services/verifyUnlock.js';
import { createProxyAdmin } from '../../services/proxyAdmin.js';
import { startTierSweep } from '../../services/tierSync.js';
import { zip, file } from '../helpers/zip.mjs';

const ON = { VIBE_VERIFY_ENABLED: 'true' };
const quiet = () => { const l = []; return { l, log: (m) => l.push(m) }; };
const admin = (state = {}) => { const calls = []; return { calls, configured: true,
    getVerify: async (a) => { calls.push(['get', a]); if (state.getErr) throw state.getErr; return { declared: state.declared === true, unlocked: state.unlocked === true }; },
    setVerify: async (a, s) => { calls.push(['set', a, s]); if (state.setErr) throw state.setErr; } }; };
const sb = ({ apps = [{ subdomain: 'my-app' }], user = { email_confirmed_at: '2026-11-01T00:00:00Z' }, appsErr, userErr } = {}) => ({
    from: () => ({ select: () => ({ eq: () => ({ eq: async () => ({ data: apps, error: appsErr ?? null }) }) }) }),
    auth: { admin: { getUserById: async () => ({ data: { user }, error: userErr ?? null }) } },
});
const USES = zip([file('index.html', '<script src="vibe.js"></script><script>vibe.verify.email("a@example.com")</script>')]);
const PLAIN = zip([file('index.html', '<script src="vibe.js"></script><script>vibe.ai.ask("hi")</script>')]);

test('the flag is exactly "true"', () => {
    assert.equal(verifyFlagOn({ VIBE_VERIFY_ENABLED: 'true' }), true);
    for (const v of [undefined, '', '1', 'TRUE', 'on', 'false']) assert.equal(verifyFlagOn({ VIBE_VERIFY_ENABLED: v }), false, String(v));
});

test('a creator is verified by a confirmed email or a confirmed phone, never by an anonymous or unconfirmed account', () => {
    assert.equal(creatorIsVerified({ email_confirmed_at: '2026-11-01' }), true); assert.equal(creatorIsVerified({ phone_confirmed_at: '2026-11-01' }), true);
    for (const u of [null, undefined, 'x', {}, { email: 'a@example.com' }, { email_confirmed_at: null, phone_confirmed_at: null }, { is_anonymous: true, email_confirmed_at: 'x' }, { app_metadata: { provider: 'anonymous' }, phone_confirmed_at: 'x' }]) assert.equal(creatorIsVerified(u), false, JSON.stringify(u));
});

test('S-3/N-3: an app is "declared" when ANY of its code files (any folder) uses vibe.verify outside a comment', () => {
    assert.equal(bundleUsesVerify(USES), true); assert.equal(bundleUsesVerify(PLAIN), false);
    assert.equal(bundleUsesVerify(zip([file('index.html', '<html></html>'), file('app.js', 'vibe.verify.find({})')])), true);
    assert.equal(bundleUsesVerify(zip([file('index.html', 'x'), file('src/js/deep/app.js', 'vibe.verify.find({})')])), true, 'nested files are read');
    assert.equal(bundleUsesVerify(zip([file('index.html', 'x'), file('pages/a.html', '<script>vibe.verify.email(a)</script>')])), true);
    assert.equal(bundleUsesVerify(zip([file('app.mjs', 'vibe.verify.email(a)')])), true);
    assert.equal(bundleUsesVerify(zip([file('index.html', 'x'), file('vibe.js', 'vibe.verify = {}'), file('vibe-verify.js', 'v.verify = {}; // vibe.verify')])), false, 'the platform\'s own files do not count');
    assert.equal(bundleUsesVerify(zip([file('notes.txt', 'vibe.verify.email(a)'), file('data.json', '{"a":"vibe.verify"}')])), false, 'only code files');
    for (const bad of [null, undefined, '', 'not a zip', 5]) assert.equal(bundleUsesVerify(bad), false);
    assert.equal(bundleUsesVerify(zip(Array.from({ length: 301 }, (_, i) => file(`f${i}.js`, 'var a;')))), false, 'more than 300 code files: unreadable, stays locked');
});

test('N-3: matches inside comments are ignored; strings and URLs do not hide a real call', () => {
    const only = (js) => bundleUsesVerify(zip([file('app.js', js)]));
    assert.equal(only('// vibe.verify.email(a)'), false); assert.equal(only('/* vibe.verify.find({}) */ var a;'), false);
    assert.equal(only('/* multi\nline vibe.verify */\nvar a = 1;'), false);
    assert.equal(only('var u = "https://x.test/a"; vibe.verify.email(a);'), true, 'a // inside a string is not a comment');
    assert.equal(only("var s = 'it\\'s'; vibe.verify.email(a);"), true);
    assert.equal(only('var a = 1; // note\nvibe.verify.email(a);'), true);
    assert.equal(only('var t = `line1\n// not a comment\n`; vibe.verify.email(a);'), true);
    assert.equal(bundleUsesVerify(zip([file('index.html', '<!-- vibe.verify.email(a) --><p>hi</p>')])), false);
    assert.equal(bundleUsesVerify(zip([file('index.html', "<p>don't</p>\n<script>vibe.verify.email(a)</script>")])), true, 'an apostrophe in prose does not swallow the script');
    assert.equal(only('var x = 1; /* unterminated vibe.verify'), false);
});

test('applyVerifyState: unlocked = declared AND verified, written only when something changes, never throws', async () => {
    let a = admin(); assert.equal(await applyVerifyState(a, 'my-app', { declared: true, verified: true }, quiet().log), 'applied'); assert.deepEqual(a.calls[1], ['set', 'my-app', { declared: true, unlocked: true }]);
    a = admin(); await applyVerifyState(a, 'my-app', { declared: true, verified: false }, quiet().log); assert.deepEqual(a.calls[1], ['set', 'my-app', { declared: true, unlocked: false }]);
    a = admin(); await applyVerifyState(a, 'my-app', { declared: false, verified: true }, quiet().log); assert.equal(a.calls.length, 1, 'not declared and nothing recorded yet: nothing to write'); 
    a = admin({ declared: true, unlocked: true }); assert.equal(await applyVerifyState(a, 'my-app', { declared: true, verified: true }, quiet().log), 'unchanged'); assert.equal(a.calls.length, 1);
    a = admin({ declared: true, unlocked: true }); await applyVerifyState(a, 'my-app', { declared: false, verified: true }, quiet().log); assert.deepEqual(a.calls[1], ['set', 'my-app', { declared: false, unlocked: false }], 'an app that stopped using it is locked again');
    a = admin({ declared: true, unlocked: false }); await applyVerifyState(a, 'my-app', { verified: true }, quiet().log); assert.deepEqual(a.calls[1], ['set', 'my-app', { declared: true, unlocked: true }], 'the sweep keeps declared and follows verification');
    a = admin({ declared: false, unlocked: false }); assert.equal(await applyVerifyState(a, 'my-app', { verified: true }, quiet().log), 'unchanged', 'the sweep never unlocks an app that never declared it');
    for (const [adm, sub] of [[null, 'my-app'], [{ configured: false }, 'my-app'], [admin(), 'BAD SUB'], [admin(), 5]]) assert.equal(await applyVerifyState(adm, sub, { declared: true, verified: true }, quiet().log), 'skipped');
    assert.equal(await applyVerifyState(admin({ getErr: Object.assign(new Error('x'), { status: 404, code: 'not_found' }) }), 'my-app', { declared: true, verified: true }, quiet().log), 'skipped');
    const q = quiet(); assert.equal(await applyVerifyState(admin({ setErr: Object.assign(new Error('secret detail'), { code: 'http_500' }) }), 'my-app', { declared: true, verified: true }, q.log), 'failed');
    assert.ok(q.l.every((m) => /code=http_500/.test(m) && !/secret detail/.test(m)));
});

test('S-3 deploy: only an app that uses vibe.verify, of a verified creator, is unlocked; an app that does not use it is never touched beyond "declared: false"', async () => {
    let a = admin();
    assert.equal(await syncVerifyForDeploy({ supabase: sb(), proxyAdmin: a, userId: 'u1', subdomain: 'my-app', bundle: USES, env: ON, log: quiet().log }), 'applied');
    assert.deepEqual(a.calls[1], ['set', 'my-app', { declared: true, unlocked: true }]);
    a = admin(); let looked = 0; const spy = sb(); const orig = spy.auth.admin.getUserById; spy.auth.admin.getUserById = async (...x) => { looked++; return orig(...x); };
    assert.equal(await syncVerifyForDeploy({ supabase: spy, proxyAdmin: a, userId: 'u1', subdomain: 'plain-app', bundle: PLAIN, env: ON, log: quiet().log }), 'unchanged');
    assert.equal(looked, 0, 'no creator lookup for an app that does not use it'); assert.equal(a.calls.length, 1);
    a = admin(); await syncVerifyForDeploy({ supabase: sb({ user: { email: 'a@example.com' } }), proxyAdmin: a, userId: 'u1', subdomain: 'my-app', bundle: USES, env: ON, log: quiet().log });
    assert.deepEqual(a.calls[1], ['set', 'my-app', { declared: true, unlocked: false }], 'declared but the creator is not verified: locked');
});

test('OFF by default: no Supabase call and no proxy call at all, in the deploy hook, the user sync and the sweep', async () => {
    const a = admin(); let touched = 0;
    const spy = { from: () => { touched++; throw new Error('must not be called'); }, auth: { admin: { getUserById: () => { touched++; } } } };
    assert.equal(await syncVerifyForDeploy({ supabase: spy, proxyAdmin: a, userId: 'u1', subdomain: 'my-app', bundle: USES, env: {}, log: quiet().log }), 'skipped');
    assert.deepEqual(await syncVerifyUnlockForUser({ supabase: spy, proxyAdmin: a, userId: 'u1', env: {}, log: quiet().log }), { applied: 0 });
    assert.equal(touched, 0); assert.equal(a.calls.length, 0);
    delete process.env.VIBE_VERIFY_ENABLED;
    let adminCalls = 0;
    const supabase = { from: (t) => ({ select: () => (t === 'user_subscriptions' ? { in: async () => ({ data: [], error: null }) } : { eq: async () => ({ data: [{ user_id: 'u1' }], error: null }) }) }), auth: { admin: { getUserById: () => { adminCalls++; } } } };
    const proxyAdmin = { configured: true, getLimits: async () => ({ defaults: {}, overrides: {} }), setLimits: async () => {}, getVerify: () => { adminCalls++; }, setVerify: () => { adminCalls++; } };
    const sweep = startTierSweep({ supabase, proxyAdmin, getStatus: async () => ({ tier: 'free' }), intervalMs: 0 });
    await sweep.runOnce(); sweep.stop(); assert.equal(adminCalls, 0);
});

test('the sweep re-reads verification: a creator who verifies later unlocks their declared apps; one who loses verification is locked again; undeclared apps stay locked', async () => {
    let a = admin({ declared: true, unlocked: false });
    assert.deepEqual(await syncVerifyUnlockForUser({ supabase: sb(), proxyAdmin: a, userId: 'u1', env: ON, log: quiet().log }), { applied: 1 }); assert.deepEqual(a.calls[1], ['set', 'my-app', { declared: true, unlocked: true }]);
    a = admin({ declared: true, unlocked: true });
    assert.deepEqual(await syncVerifyUnlockForUser({ supabase: sb({ user: { email: 'a@example.com' } }), proxyAdmin: a, userId: 'u1', env: ON, log: quiet().log }), { applied: 1 }); assert.deepEqual(a.calls[1], ['set', 'my-app', { declared: true, unlocked: false }]);
    a = admin({ declared: false });
    assert.deepEqual(await syncVerifyUnlockForUser({ supabase: sb(), proxyAdmin: a, userId: 'u1', env: ON, log: quiet().log }), { applied: 0 }); assert.equal(a.calls.length, 1);
    a = admin(); assert.deepEqual(await syncVerifyUnlockForUser({ supabase: sb({ apps: [] }), proxyAdmin: a, userId: 'u1', env: ON, log: quiet().log }), { applied: 0 }); assert.equal(a.calls.length, 0);
    for (const s of [sb({ appsErr: { code: '42P01' } }), sb({ userErr: { code: 'x' } })]) { const q = quiet(); assert.deepEqual(await syncVerifyUnlockForUser({ supabase: s, proxyAdmin: admin(), userId: 'u1', env: ON, log: q.log }), { applied: 0 }); assert.equal(q.l.length, 1); }
    assert.deepEqual(await syncVerifyUnlockForUser({ supabase: sb(), proxyAdmin: { configured: false }, userId: 'u1', env: ON, log: quiet().log }), { applied: 0 });
});

test('the proxy admin client has getVerify and setVerify on the verify route with the admin token', async () => {
    const calls = [];
    const fetchImpl = async (url, init) => { calls.push({ url: String(url), method: init.method, body: init.body ? JSON.parse(init.body) : undefined }); return new Response(JSON.stringify({ unlocked: true }), { status: 200, headers: { 'content-type': 'application/json' } }); };
    const p = createProxyAdmin({ baseUrl: 'https://proxy.test', token: 'admin-token-' + 'x'.repeat(40), fetchImpl });
    await p.getVerify('my-app'); await p.setVerify('my-app', { declared: true, unlocked: true });
    assert.deepEqual(calls.map((c) => [c.method, c.url, c.body]), [['GET', 'https://proxy.test/admin/apps/my-app/verify', undefined], ['POST', 'https://proxy.test/admin/apps/my-app/verify', { declared: true, unlocked: true }]]);
});
