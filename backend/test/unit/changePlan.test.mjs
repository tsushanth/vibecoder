import test from 'node:test';
import assert from 'node:assert/strict';
import { MAX_STEP_CHARS, normalizeChangePlan, changePlanUserMessage, changePlanEnabled, parseChangePlanReply } from '../../lib/changePlan.js';

test('change plan: switch, reply checks, bounded message', () => {
    assert.equal(changePlanEnabled({}), false);
    assert.equal(changePlanEnabled({ CHANGE_PLAN_ENABLED: 'true' }), true);
    assert.deepEqual(normalizeChangePlan({ summary: ' Add a dark mode. ', steps: ['Add a switch', '', 'Remember the choice', 5] }), { summary: 'Add a dark mode.', steps: ['Add a switch', 'Remember the choice'] });
    assert.equal(normalizeChangePlan({ summary: 'x', steps: [] }), null);
    assert.equal(normalizeChangePlan({ steps: ['a'] }), null);
    assert.equal(normalizeChangePlan(null), null);
    assert.equal(normalizeChangePlan({ summary: 'x', steps: Array(10).fill('s') }).steps.length, 6);
    const long = 'Add a tip split screen that lets the person choose how many people share the bill, shows each share rounded up to the cent, and keeps the last choice so the next bill opens with the same number of people';
    assert.ok(long.length > 160);
    assert.equal(normalizeChangePlan({ summary: 'x', steps: [long] }).steps[0], long);
    assert.equal(normalizeChangePlan({ summary: 'x', steps: ['a'.repeat(900)] }).steps[0].length, MAX_STEP_CHARS);
    const m = changePlanUserMessage({ title: 'Shop', initialPrompt: 'p'.repeat(5000), change: 'make it blue' });
    assert.ok(m.includes('App title: Shop') && m.includes('Change requested: make it blue'));
    assert.ok(m.length < 2800);
    assert.ok(changePlanUserMessage({}).includes('(none)'));
});

test('change plan reply: read after the prefilled "{", in a fence, after a sentence; truncated or empty is no plan', () => {
    const want = { summary: 'Add a dark mode.', steps: ['Add a switch', 'Remember the choice'] };
    const obj = JSON.stringify(want);
    assert.deepEqual(parseChangePlanReply(obj.slice(1)).plan, want, 'reply continues the prefilled brace');
    assert.deepEqual(parseChangePlanReply(obj).plan, want, 'reply wrote its own brace');
    assert.deepEqual(parseChangePlanReply('Here is the plan:\n```json\n' + obj + '\n```').plan, want, 'fence after a sentence');
    const cut = parseChangePlanReply(obj.slice(1, 40));
    assert.equal(cut.plan, null);
    assert.equal(parseChangePlanReply('').plan, null);
    assert.equal(parseChangePlanReply(undefined).plan, null);
    assert.equal(parseChangePlanReply('"summary": "x", "steps": []}').sawObject, true);
});
