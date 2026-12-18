import test from 'node:test';
import assert from 'node:assert/strict';
import { readSignedPlan, signPlan, PLAN_TOKEN_TTL_SECONDS } from '../../lib/planToken.js';

const env = { INTERNAL_SECRET: 'x'.repeat(32) };
const plan = { summary: 'A salon page.', features: ['Services', 'Booking'], style: 'calm' };
const normalize = (p) => (p && typeof p.summary === 'string' && Array.isArray(p.features) ? { summary: p.summary.trim(), features: p.features.map((f) => String(f).trim()), style: p.style || 'x' } : null);
const now = Date.UTC(2026, 11, 18);
const read = (o) => readSignedPlan({ userId: 'u1', prompt: 'a salon', plan, normalize, now, env, ...o });

test('a plan signed for a person and their words reads back, in the normalized shape', () => {
    const token = signPlan({ userId: 'u1', prompt: ' a salon ', plan, now, env });
    assert.deepEqual(read({ token }), plan, 'the prompt is trimmed on both sides');
    assert.deepEqual(read({ token, plan: { ...plan, summary: '  A salon page.  ' } }), plan, 'checked after the same normalizer');
});

test('anything else reads as no plan', () => {
    const token = signPlan({ userId: 'u1', prompt: 'a salon', plan, now, env });
    assert.equal(read({ token, userId: 'u2' }), null);
    assert.equal(read({ token, prompt: 'a cafe' }), null);
    assert.equal(read({ token, plan: { ...plan, features: ['Services', 'Booking', 'More'] } }), null);
    assert.equal(read({ token, plan: { ...plan, style: 'loud' } }), null);
    assert.equal(read({ token, now: now + (PLAN_TOKEN_TTL_SECONDS + 1) * 1000 }), null, 'expired');
    assert.equal(read({ token, env: { INTERNAL_SECRET: 'y'.repeat(32) } }), null, 'another secret');
    assert.equal(read({ token: token.replace(/.$/, (c) => (c === 'A' ? 'B' : 'A')) }), null);
    for (const bad of [undefined, '', 'x', '1.2', `${'9'.repeat(13)}.${'a'.repeat(43)}`, 'a'.repeat(300), 42]) assert.equal(read({ token: bad }), null, String(bad));
    assert.equal(read({ token, plan: null }), null);
});

test('no secret or a short one: no token, and nothing reads', () => {
    assert.equal(signPlan({ userId: 'u1', prompt: 'a', plan, env: {} }), null);
    assert.equal(signPlan({ userId: 'u1', prompt: 'a', plan, env: { INTERNAL_SECRET: 'short' } }), null);
    assert.equal(signPlan({ userId: '', prompt: 'a', plan, env }), null);
    assert.equal(signPlan({ userId: 'u1', prompt: 'a', plan: null, env }), null);
    const token = signPlan({ userId: 'u1', prompt: 'a salon', plan, now, env });
    assert.equal(read({ token, env: {} }), null);
});
