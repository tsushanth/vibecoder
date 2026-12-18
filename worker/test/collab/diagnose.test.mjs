// "Fix it": a change starts from what an automatic run of the current app finds, and a problem report is diagnosed first.
import test from 'node:test';
import assert from 'node:assert/strict';
import { DIAGNOSE_ASK_RULE, DIAGNOSE_RULES, NOTES_RULES } from '../../lib/collab.js';
import { buildMessages } from '../../lib/generate.js';
import { APP } from './harness.mjs';

const a = { rules: 'R', kind: 'tweak', prompt: 'fix it', existing: { 'index.html': APP } };

test('off: a change prompt is what it was', () => {
    assert.deepEqual(buildMessages({ ...a, diagnose: null }), buildMessages(a));
});

test('on: the rules are added to changes, with what the run found, and never to a new app', () => {
    const none = buildMessages({ ...a, diagnose: [] })[1].content;
    assert.ok(none.endsWith(DIAGNOSE_RULES)); assert.doesNotMatch(none, /automatic run of the app as it is/);
    const some = buildMessages({ ...a, diagnose: ['the screen shows "NaN:NaN"'], notes: true })[1].content;
    assert.match(some, /automatic run of the app as it is[\s\S]*NaN:NaN/); assert.ok(some.includes(NOTES_RULES));
    assert.ok(!none.includes(DIAGNOSE_ASK_RULE));
    assert.ok(buildMessages({ ...a, diagnose: [], answer: true })[1].content.endsWith(DIAGNOSE_ASK_RULE));
    assert.deepEqual(buildMessages({ rules: 'R', prompt: 'x', diagnose: ['y'] }), buildMessages({ rules: 'R', prompt: 'x' }));
});
