import test from 'node:test';
import assert from 'node:assert/strict';
import { normalizeChangePlan, changePlanUserMessage, changePlanEnabled } from '../../lib/changePlan.js';

test('change plan: switch, reply checks, bounded message', () => {
    assert.equal(changePlanEnabled({}), false);
    assert.equal(changePlanEnabled({ CHANGE_PLAN_ENABLED: 'true' }), true);
    assert.deepEqual(normalizeChangePlan({ summary: ' Add a dark mode. ', steps: ['Add a switch', '', 'Remember the choice', 5] }), { summary: 'Add a dark mode.', steps: ['Add a switch', 'Remember the choice'] });
    assert.equal(normalizeChangePlan({ summary: 'x', steps: [] }), null);
    assert.equal(normalizeChangePlan({ steps: ['a'] }), null);
    assert.equal(normalizeChangePlan(null), null);
    assert.equal(normalizeChangePlan({ summary: 'x', steps: Array(10).fill('s') }).steps.length, 6);
    const m = changePlanUserMessage({ title: 'Shop', initialPrompt: 'p'.repeat(5000), change: 'make it blue' });
    assert.ok(m.includes('App title: Shop') && m.includes('Change requested: make it blue'));
    assert.ok(m.length < 2800);
    assert.ok(changePlanUserMessage({}).includes('(none)'));
});
