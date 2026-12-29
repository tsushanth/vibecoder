import test from 'node:test';
import assert from 'node:assert/strict';
import { modelsForTry } from '../lib/generate.js';

const M = ['openai/luna', 'openai-direct/luna', 'deepseek/v4', 'kimi/k2'];

test('modelsForTry: no retry keeps the configured order', () => {
    for (const n of [undefined, null, 0, -1, 1.5, '1', 10]) assert.deepEqual(modelsForTry(M, n), M);
});

test('modelsForTry: a retry starts with another model and keeps every model', () => {
    assert.deepEqual(modelsForTry(M, 1), ['openai-direct/luna', 'deepseek/v4', 'kimi/k2', 'openai/luna']);
    assert.deepEqual(modelsForTry(M, 2), ['deepseek/v4', 'kimi/k2', 'openai/luna', 'openai-direct/luna']);
    assert.deepEqual(modelsForTry(M, 4), M); // wraps around
    assert.deepEqual(modelsForTry(['only'], 1), ['only']);
    assert.deepEqual(M, ['openai/luna', 'openai-direct/luna', 'deepseek/v4', 'kimi/k2']); // not changed in place
});
