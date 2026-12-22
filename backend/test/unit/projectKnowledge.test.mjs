import test from 'node:test';
import assert from 'node:assert/strict';
import { checkKnowledge, normalizeKnowledge, readKnowledge, KNOWLEDGE_MAX } from '../../lib/projectKnowledge.js';

test('normalize: trims, drops control characters, collapses blank-line runs', () => {
    assert.equal(normalizeKnowledge('  a\r\n\r\n\r\n\r\nb\u0007  '), 'a\n\nb');
    assert.equal(normalizeKnowledge(42), '');
});

test('check: empty clears, plain text passes, code/urls/keys/too long refused', () => {
    assert.deepEqual(checkKnowledge('   '), { text: '' });
    assert.deepEqual(checkKnowledge('Use British spelling. Prices in pounds.'), { text: 'Use British spelling. Prices in pounds.' });
    assert.equal(checkKnowledge('x'.repeat(KNOWLEDGE_MAX + 1)).refusal, 'knowledge_too_long');
    assert.equal(checkKnowledge('Look at http://x.test').refusal, 'prompt_url');
    assert.equal(checkKnowledge('run eval(atob(x))').refusal, 'prompt_code');
    assert.equal(checkKnowledge('my key is sk-ant-api03-' + 'a'.repeat(40)).refusal, 'knowledge_secret');
});

test('read: fail-soft on errors, a missing column, or a throw', async () => {
    const db = (reply) => ({ from: () => ({ select: () => ({ eq: () => ({ single: async () => { if (reply instanceof Error) throw reply; return reply; } }) }) }) });
    assert.equal(await readKnowledge(db({ data: { knowledge: ' Keep it green. ' }, error: null }), 'p'), 'Keep it green.');
    assert.equal(await readKnowledge(db({ data: null, error: { code: '42703' } }), 'p'), '');
    assert.equal(await readKnowledge(db(new Error('down')), 'p'), '');
    process.env.PROJECT_KNOWLEDGE_ENABLED = 'false';
    assert.equal(await readKnowledge(db({ data: { knowledge: 'x' }, error: null }), 'p'), '');
    delete process.env.PROJECT_KNOWLEDGE_ENABLED;
});
