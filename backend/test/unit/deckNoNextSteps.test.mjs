import test from 'node:test';
import assert from 'node:assert/strict';
import { nextStepsPayload } from '../../lib/collabFlow.js';

const STEPS = [{ id: 'dark_mode', label: 'Add a dark mode', prompt: 'Add a dark mode with a switch that remembers my choice' }];

test('an app result carries its next steps', () => {
    assert.deepEqual(nextStepsPayload({ nextSteps: STEPS }), { nextSteps: STEPS });
});

test('a slide deck result never carries app change ideas, even if some were sent', () => {
    assert.equal(nextStepsPayload({ outputType: 'slides', nextSteps: STEPS }), null);
    assert.equal(nextStepsPayload({ outputType: 'slides' }), null);
});

test('a dashboard result never carries app change ideas either', () => {
    assert.equal(nextStepsPayload({ outputType: 'dashboard', nextSteps: STEPS }), null);
});
