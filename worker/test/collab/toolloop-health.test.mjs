// The real worker starts with the tool loop switch off by default, shows it in /health, and takes the limits from its environment.
import test from 'node:test';
import assert from 'node:assert/strict';
import { worker } from './harness.mjs';

test('off by default; on only with exactly "true", with the limits shown', async () => {
    await worker('x', async ({ health }) => { assert.deepEqual((await health()).toolLoop, { enabled: false }); });
    await worker('x', async ({ health }) => { assert.equal((await health()).toolLoop.enabled, false); }, { TOOL_LOOP_ENABLED: '1' });
    await worker('x', async ({ health }) => {
        const h = (await health()).toolLoop;
        assert.equal(h.enabled, true); assert.equal(h.maxSteps, 5); assert.equal(h.maxUsd, 0.02); assert.equal(h.maxMs, 90000);
    }, { TOOL_LOOP_ENABLED: 'true', TOOL_LOOP_MAX_STEPS: '5', TOOL_LOOP_MAX_USD: '0.02', TOOL_LOOP_MAX_MS: '90000' });
});
