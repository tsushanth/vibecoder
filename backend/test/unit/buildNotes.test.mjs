import test from 'node:test';
import assert from 'node:assert/strict';
import { cleanNotes, NOTE_CODES, resultNotes } from '../../lib/buildNotes.js';

test('only the known codes pass, with their text, in a fixed shape', () => {
    const out = cleanNotes([{ code: 'device', text: 'Data stays on this phone.' }, { code: 'push', text: 'Push is not available.' }]);
    assert.deepEqual(out, [{ code: 'device', text: 'Data stays on this phone.' }, { code: 'push', text: 'Push is not available.' }]);
    assert.deepEqual([...NOTE_CODES].sort(), ['device', 'messaging', 'ownonly', 'public', 'push']);
});

test('unknown codes, missing text, non-strings, duplicates and extra fields are dropped', () => {
    const out = cleanNotes([
        { code: 'device', text: 'ok', extra: 'x' }, { code: 'device', text: 'again' }, { code: 'evil', text: 'x' }, { code: 'push' }, { code: 'push', text: 12 },
        { code: 'messaging', text: '   ' }, null, 'device', { text: 'no code' },
    ]);
    assert.deepEqual(out, [{ code: 'device', text: 'ok' }]);
});

test('text is trimmed, stripped of markup and limited to 300 characters; at most 5 notes', () => {
    const [n] = cleanNotes([{ code: 'public', text: `  <b>hello</b> ${'x'.repeat(500)}  ` }]);
    assert.ok(n.text.length <= 300);
    assert.ok(!/[<>]/.test(n.text));
    assert.ok(n.text.startsWith('hello'));
    assert.equal(cleanNotes(NOTE_CODES.map((c) => ({ code: c, text: 'a' })).concat(NOTE_CODES.map((c) => ({ code: c, text: 'b' })))).length, 5);
});

test('anything that is not an array gives nothing', () => {
    for (const v of [undefined, null, 'device', 12, {}, { code: 'device', text: 'x' }]) assert.deepEqual(cleanNotes(v), []);
});

test('resultNotes adds the field only when there is something to say (old clients see the same result as before)', () => {
    assert.deepEqual(resultNotes(undefined), {});
    assert.deepEqual(resultNotes([]), {});
    assert.deepEqual(resultNotes([{ code: 'nope', text: 'x' }]), {});
    assert.deepEqual(resultNotes([{ code: 'device', text: 'Data stays on this phone.' }]), { notes: [{ code: 'device', text: 'Data stays on this phone.' }] });
});
