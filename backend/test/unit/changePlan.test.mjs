import test from 'node:test';
import assert from 'node:assert/strict';
import { MAX_STEP_CHARS, normalizeChangePlan, changePlanUserMessage, changePlanEnabled } from '../../lib/changePlan.js';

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
