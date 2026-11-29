import test from 'node:test';
import assert from 'node:assert/strict';
import { normalizeNotes, buildStepIndex } from './buildNotes.ts';

test('normalizeNotes keeps well-formed notes, trims and clips them, and shows nothing for a malformed answer', () => {
  assert.deepEqual(normalizeNotes(undefined), []);
  assert.deepEqual(normalizeNotes('x'), []);
  assert.deepEqual(normalizeNotes([null, 5, {}, { text: '  ' }, { code: 1, text: 7 }]), []);
  assert.deepEqual(normalizeNotes([{ code: 'a', text: ' hello ' }]), [{ code: 'a', text: 'hello' }]);
  assert.deepEqual(normalizeNotes([{ text: 'no code' }]), [{ code: '', text: 'no code' }]);
  const many = normalizeNotes(Array.from({ length: 9 }, (_, i) => ({ code: `c${i}`, text: 't'.repeat(900) })));
  assert.equal(many.length, 3); assert.equal(many[0].text.length, 300);
});

test('buildStepIndex: the server phase names (generate, validate, fix, polish, verify) and their -ing forms map to the same steps; others do not match', () => {
  assert.deepEqual(['generate', 'generating', 'validate', 'validating', 'fix', 'fixing', 'polish', 'polishing', 'verify', 'verifying'].map(buildStepIndex), [0, 0, 1, 1, 2, 2, 3, 3, 4, 4]);
  assert.equal(buildStepIndex('package'), -1); assert.equal(buildStepIndex(''), -1);
});
