import test from 'node:test';
import assert from 'node:assert/strict';
import { signUnsubscribe, verifyUnsubscribe, signClick, verifyClick, verifySvixSignature, MIN_SECRET_LENGTH } from '../../lib/returnMailToken.js';
import { createHmac } from 'node:crypto';

const SECRET = 'test-secret-not-for-production-0123456789';
const U = '11111111-2222-3333-4444-555555555555';
const P = '0a1b2c3d-1111-2222-3333-444455556666';

test('unsubscribe token: signed per user, verifies, no expiry, one canonical spelling', () => {
    const t = signUnsubscribe(SECRET, U);
    assert.deepEqual(verifyUnsubscribe(SECRET, t), { ok: true, userId: U });
    assert.deepEqual(verifyUnsubscribe(SECRET, t), { ok: true, userId: U }, 'old links keep working');
    assert.match(t, /^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/);
});

test('unsubscribe token: another secret, another user, tampering, a click token and junk all fail', () => {
    const t = signUnsubscribe(SECRET, U);
    assert.equal(verifyUnsubscribe('another-secret-another-secret-0000', t).ok, false);
    const [body, mac] = t.split('.');
    const forged = `${Buffer.from(JSON.stringify({ k: 'u', u: '99999999-2222-3333-4444-555555555555' })).toString('base64url')}.${mac}`;
    assert.equal(verifyUnsubscribe(SECRET, forged).ok, false);
    assert.equal(verifyUnsubscribe(SECRET, `${body}.${mac.slice(0, -2)}${mac.at(-2) === 'A' ? 'B' : 'A'}${mac.at(-1)}`).ok, false);
    const last = mac.at(-1); const sibling = 'AQgw'.includes(last) ? 'AQgw'.replace(last, '').at(0) : null; // same decoded bytes, different spelling
    if (sibling) assert.equal(verifyUnsubscribe(SECRET, `${body}.${mac.slice(0, -1)}${sibling}`).ok, false, 'a second spelling of the same bytes is refused');
    assert.equal(verifyUnsubscribe(SECRET, signClick(SECRET, { userId: U, campaign: 'lapsed_visits', dest: 'home', now: 1000 })).ok, false, 'purpose separation');
    for (const junk of [undefined, null, '', 'x', 'a.b.c', '.', 'e30.e30', 'x'.repeat(500), 42, {}]) assert.equal(verifyUnsubscribe(SECRET, junk).ok, false);
    assert.throws(() => signUnsubscribe('short', U), /secret/);
    assert.throws(() => signUnsubscribe(SECRET, 'jane@example.com'), /user/);
    assert.throws(() => signUnsubscribe(SECRET, 'tg:12345'), /user/);
    assert.ok(MIN_SECRET_LENGTH >= 32);
});

test('click token: names the person, campaign and destination, expires after 90 days, and a project id must be a uuid', () => {
    const now = Date.parse('2026-12-01T00:00:00Z');
    const t = signClick(SECRET, { userId: U, campaign: 'lapsed_visits', dest: 'project', projectId: P, now });
    assert.deepEqual(verifyClick(SECRET, t, now + 1000), { ok: true, userId: U, campaign: 'lapsed_visits', dest: 'project', projectId: P });
    assert.equal(verifyClick(SECRET, t, now + 91 * 86400_000).ok, false);
    assert.equal(verifyClick('another-secret-another-secret-0000', t, now).ok, false);
    assert.equal(verifyClick(SECRET, signUnsubscribe(SECRET, U), now).ok, false);
    assert.throws(() => signClick(SECRET, { userId: U, campaign: 'lapsed_visits', dest: 'project', projectId: '../x', now }), /project/);
    assert.throws(() => signClick(SECRET, { userId: U, campaign: 'free text', dest: 'home', now }), /campaign/);
    assert.throws(() => signClick(SECRET, { userId: U, campaign: 'lapsed_visits', dest: 'https://evil.test', now }), /dest/);
    // a tampered destination does not verify
    const [body, mac] = t.split('.');
    const p = JSON.parse(Buffer.from(body, 'base64url').toString()); p.d = 'home';
    assert.equal(verifyClick(SECRET, `${Buffer.from(JSON.stringify(p)).toString('base64url')}.${mac}`, now).ok, false);
});

test('provider webhook signature (Svix format used by the mail provider): valid, wrong, stale, missing', () => {
    const key = Buffer.from('0123456789abcdef0123456789abcdef');
    const secret = `whsec_${key.toString('base64')}`;
    const body = '{"type":"email.bounced"}';
    const ts = 1_800_000_000;
    const sig = createHmac('sha256', key).update(`msg_1.${ts}.${body}`).digest('base64');
    const headers = (s = `v1,${sig}`, t = String(ts)) => ({ 'svix-id': 'msg_1', 'svix-timestamp': t, 'svix-signature': s });
    assert.equal(verifySvixSignature({ secret, headers: headers(), rawBody: body, nowMs: ts * 1000 }), true);
    assert.equal(verifySvixSignature({ secret, headers: headers(`v1,bogus v1,${sig}`), rawBody: body, nowMs: ts * 1000 }), true, 'any listed signature may match');
    assert.equal(verifySvixSignature({ secret, headers: headers('v1,AAAA'), rawBody: body, nowMs: ts * 1000 }), false);
    assert.equal(verifySvixSignature({ secret, headers: headers(), rawBody: body + ' ', nowMs: ts * 1000 }), false);
    assert.equal(verifySvixSignature({ secret, headers: headers(), rawBody: body, nowMs: (ts + 600) * 1000 }), false, 'older than 5 minutes');
    assert.equal(verifySvixSignature({ secret, headers: {}, rawBody: body, nowMs: ts * 1000 }), false);
    assert.equal(verifySvixSignature({ secret: '', headers: headers(), rawBody: body, nowMs: ts * 1000 }), false);
    assert.equal(verifySvixSignature({ secret: 'not-a-whsec', headers: headers(), rawBody: body, nowMs: ts * 1000 }), false);
});

// A correctly signed payload is still checked field by field: the project id ends up in a redirect path.
const forge = (payload, purpose = 'click') => {
    const body = Buffer.from(JSON.stringify(payload)).toString('base64url');
    return `${body}.${createHmac('sha256', SECRET).update(`vb-return-mail:v1:${purpose}:${body}`).digest('base64url')}`;
};

test('click token: a validly signed payload with a bad project id, destination, campaign or user is still refused', () => {
    const now = Date.parse('2026-12-01T00:00:00Z');
    const good = { k: 'c', u: U, c: 'lapsed_visits', d: 'project', p: P, e: now + 1000 };
    assert.equal(verifyClick(SECRET, forge(good), now).ok, true, 'the forge helper matches the real signer');
    for (const bad of [{ p: '../../admin' }, { p: '0a1b2c3d' }, { p: undefined }, { d: 'https://evil.test' }, { d: 'dashboard' }, { c: 'free text' }, { u: 'tg:123' }, { e: now - 1 }, { e: 'never' }, { k: 'u' }]) {
        assert.equal(verifyClick(SECRET, forge({ ...good, ...bad }), now).ok, false, JSON.stringify(bad));
    }
});

test('the signature is bound to the purpose: a click payload signed as an unsubscribe token (and the reverse) does not verify', () => {
    const now = Date.parse('2026-12-01T00:00:00Z');
    assert.equal(verifyClick(SECRET, forge({ k: 'c', u: U, c: 'lapsed_edit', d: 'home', e: now + 1000 }, 'unsub'), now).ok, false);
    assert.equal(verifyUnsubscribe(SECRET, forge({ k: 'u', u: U }, 'click')).ok, false);
    assert.equal(verifyUnsubscribe(SECRET, forge({ k: 'u', u: U }, 'unsub')).ok, true);
});
