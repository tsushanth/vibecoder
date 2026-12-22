import '../helpers/env.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { readEditedPlan, normalizeEditedPlan, EDITED_PLAN_LIMITS } from '../../lib/editedPlan.js';
import { withPlan } from '../../lib/collabFlow.js';

const body = (approvedPlan, planEdited = true) => ({ approvedPlan, planEdited });
const good = { summary: 'A tracker for my bakery orders.', features: ['Add an order', '  List today\'s orders ', '', 'Mark as paid'], style: 'Warm' };

test('only an edited plan, and only while plans reach the builder', () => {
    assert.deepEqual(readEditedPlan(body(good), { enabled: false }), { plan: null });
    assert.deepEqual(readEditedPlan(body(good, false), { enabled: true }), { plan: null });
    assert.deepEqual(readEditedPlan({ approvedPlan: good, planEdited: 'true' }, { enabled: true }), { plan: null });
    const r = readEditedPlan(body(good), { enabled: true });
    assert.deepEqual(r.plan, { summary: 'A tracker for my bakery orders.', features: ['Add an order', 'List today\'s orders', 'Mark as paid'], style: 'Warm' });
});

test('caps and junk', () => {
    const p = normalizeEditedPlan({ summary: 'x'.repeat(999), features: Array.from({ length: 20 }, (_, i) => `f${i} ${'y'.repeat(300)}`), style: 7 });
    assert.equal(p.summary.length, EDITED_PLAN_LIMITS.summary);
    assert.equal(p.features.length, EDITED_PLAN_LIMITS.features);
    assert.ok(p.features.every((f) => f.length <= EDITED_PLAN_LIMITS.feature));
    assert.equal(p.style, '');
    assert.equal(normalizeEditedPlan({ summary: '  ', features: ['', 3] }), null);
    assert.equal(normalizeEditedPlan('nope'), null);
    assert.equal(normalizeEditedPlan({ summary: 'a\u0000b\nc' }).summary, 'a b c');
});

test('the same checks as the request: code, web addresses, keys', () => {
    assert.equal(readEditedPlan(body({ summary: 'ok', features: ['run eval(atob(x))'] }), { enabled: true }).refusal, 'prompt_code');
    assert.equal(readEditedPlan(body({ summary: 'like https://example.com', features: [] }), { enabled: true }).refusal, 'prompt_url');
    assert.equal(readEditedPlan(body({ summary: 'use sk-ant-api03-' + 'A'.repeat(40), features: [] }), { enabled: true }).refusal, 'plan_secret');
});

test('the builder gets the edited outline after the request', () => {
    const r = readEditedPlan(body(good), { enabled: true });
    const words = withPlan('bakery orders app', r.plan);
    assert.ok(words.startsWith('bakery orders app\n\nBefore pressing Build'));
    assert.ok(words.includes('- Mark as paid'));
});
