import test from 'node:test';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { signToken, verifyToken, TokenError, tokensConfigured, TTL_SECONDS } from '../../lib/nextStepToken.js';

const env = { NEXT_STEPS_TOKEN_SECRET: 'unit-test-secret-not-for-production-0123456789' };
const U = 'user-123'; const P = '00000000-0000-4000-8000-000000000001'; const N = '00000000-0000-4000-8000-000000000009';
const code = (fn) => { try { fn(); } catch (e) { assert.ok(e instanceof TokenError, String(e)); return e.code; } return null; };
const T0 = Date.parse('2026-12-10T12:00:00Z');

test('round trip for each scope; the scope and the ids come back', () => {
    const all = verifyToken(signToken({ scope: 'all', userId: U, now: T0, env }), { scope: 'all', now: T0, env });
    assert.deepEqual([all.scope, all.userId, all.projectId], ['all', U, undefined]);
    const proj = verifyToken(signToken({ scope: 'proj', userId: U, projectId: P, now: T0, env }), { scope: 'proj', now: T0, env });
    assert.deepEqual([proj.userId, proj.projectId], [U, P]);
    const open = verifyToken(signToken({ scope: 'open', userId: U, projectId: P, notificationId: N, now: T0, env }), { scope: 'open', now: T0, env });
    assert.deepEqual([open.projectId, open.notificationId], [P, N]);
});

test('a changed payload or signature is refused (tamper)', () => {
    const t = signToken({ scope: 'proj', userId: U, projectId: P, now: T0, env });
    const [body, sig] = t.split('.');
    const forged = (o) => `${Buffer.from(JSON.stringify({ ...JSON.parse(Buffer.from(body, 'base64url').toString()), ...o })).toString('base64url')}.${sig}`;
    assert.equal(code(() => verifyToken(forged({ u: 'someone-else' }), { now: T0, env })), 'bad_signature', 'another user');
    assert.equal(code(() => verifyToken(forged({ s: 'all' }), { now: T0, env })), 'bad_signature', 'a wider scope');
    assert.equal(code(() => verifyToken(forged({ exp: 4102444800 }), { now: T0, env })), 'bad_signature', 'a longer life');
    assert.equal(code(() => verifyToken(`${body}.${sig.slice(0, -2)}AA`, { now: T0, env })), 'bad_signature');
    assert.equal(code(() => verifyToken(`${body}.`, { now: T0, env })), 'malformed');
    assert.equal(code(() => verifyToken(t, { now: T0, env: { NEXT_STEPS_TOKEN_SECRET: 'a-different-secret-that-is-long-enough-xx' } })), 'bad_signature', 'signed with another secret');
});

test('expiry: valid until exp, refused at and after it; stop links last a year, open records 45 days', () => {
    const t = signToken({ scope: 'all', userId: U, now: T0, env });
    assert.equal(code(() => verifyToken(t, { now: T0 + (TTL_SECONDS.all - 1) * 1000, env })), null);
    assert.equal(code(() => verifyToken(t, { now: T0 + TTL_SECONDS.all * 1000, env })), 'expired');
    const o = signToken({ scope: 'open', userId: U, projectId: P, notificationId: N, now: T0, env });
    assert.equal(code(() => verifyToken(o, { now: T0 + 46 * 86400_000, env })), 'expired');
    assert.equal(code(() => verifyToken(signToken({ scope: 'all', userId: U, now: T0, ttlSeconds: -5, env }), { now: T0, env })), 'expired');
});

test('a token only does its own job: scope mismatch is refused', () => {
    const stopProject = signToken({ scope: 'proj', userId: U, projectId: P, now: T0, env });
    assert.equal(code(() => verifyToken(stopProject, { scope: 'all', now: T0, env })), 'wrong_scope');
    assert.equal(code(() => verifyToken(stopProject, { scope: 'open', now: T0, env })), 'wrong_scope');
});

test('no secret, a short secret or bad input: refuses instead of signing weakly', () => {
    assert.equal(tokensConfigured({}), false); assert.equal(tokensConfigured({ NEXT_STEPS_TOKEN_SECRET: 'short' }), false); assert.equal(tokensConfigured(env), true);
    assert.equal(code(() => signToken({ scope: 'all', userId: U, env: {} })), 'no_secret');
    assert.equal(code(() => signToken({ scope: 'all', userId: U, env: { NEXT_STEPS_TOKEN_SECRET: 'x'.repeat(31) } })), 'no_secret');
    assert.equal(code(() => verifyToken('a.b', { env: {} })), 'no_secret');
    assert.equal(code(() => signToken({ scope: 'proj', userId: U, projectId: 'nope', env })), 'bad_input');
    assert.equal(code(() => signToken({ scope: 'open', userId: U, projectId: P, env })), 'bad_input', 'open needs a notification id');
    assert.equal(code(() => signToken({ scope: 'nope', userId: U, env })), 'bad_input');
    assert.equal(code(() => signToken({ scope: 'all', userId: 'a b', env })), 'bad_input');
});

test('garbage input is malformed, never a crash', () => {
    for (const bad of [undefined, null, 5, '', 'abc', 'a.b.c', 'a b.c', `${'x'.repeat(2000)}.y`, '..', '{}.{}']) assert.ok(['malformed', 'bad_signature'].includes(code(() => verifyToken(bad, { env }))), String(bad));
    // a correctly signed body that is not a token payload
    const body = Buffer.from('not json').toString('base64url');
    const signed = `${body}.${createHmac('sha256', env.NEXT_STEPS_TOKEN_SECRET).update(body).digest('base64url')}`;
    assert.equal(code(() => verifyToken(signed, { env })), 'malformed');
    const noScope = Buffer.from(JSON.stringify({ v: 1, s: 'nope', u: U, exp: 4102444800 })).toString('base64url');
    assert.equal(code(() => verifyToken(`${noScope}.${createHmac('sha256', env.NEXT_STEPS_TOKEN_SECRET).update(noScope).digest('base64url')}`, { env })), 'malformed');
});
