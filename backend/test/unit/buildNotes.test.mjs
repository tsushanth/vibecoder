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

import { makeBuilder } from '../helpers/supabaseStub.mjs';
import { cleanFindings, buildMeasures, saveBuildNotes, _resetNotesWarning } from '../../lib/buildNotes.js';
import { cleanProps, PROP_KEYS, HONESTY_FINDING_IDS } from '../../lib/appEvents.js';

test('findings: only the three known ids, in order, no duplicates, no free text', () => {
    assert.deepEqual([...HONESTY_FINDING_IDS], ['backend.localstorage_as_database', 'backend.fake_login', 'backend.mock_data_as_database']);
    assert.deepEqual(cleanFindings(['backend.fake_login', 'backend.fake_login', 'x', 'secret@example.com', 12, 'backend.localstorage_as_database']), ['backend.localstorage_as_database', 'backend.fake_login']);
    for (const v of [undefined, null, 'backend.fake_login', {}, 5]) assert.deepEqual(cleanFindings(v), []);
});

test('app event props: uses_platform and needs_backend are booleans, findings is a list of known ids', () => {
    assert.ok(['uses_platform', 'needs_backend', 'findings'].every((k) => PROP_KEYS.includes(k)));
    assert.deepEqual(cleanProps({ uses_platform: true, needs_backend: false, findings: ['backend.fake_login', 'junk'] }), { uses_platform: true, needs_backend: false, findings: ['backend.fake_login'] });
    assert.deepEqual(cleanProps({ uses_platform: 'yes', needs_backend: 1, findings: 'backend.fake_login' }), {});
    assert.deepEqual(cleanProps({ findings: [] }), {});
});

test('buildMeasures turns a worker result or callback into the event props (codes and booleans only)', () => {
    assert.deepEqual(buildMeasures({ capability: 'device_only', smoke: 'warn', usesPlatform: false, needsBackend: true, findings: ['backend.fake_login'], notes: [{ code: 'device', text: 'x' }] }),
        { backend_mode: 'device_only', smoke: 'warn', uses_platform: false, needs_backend: true, findings: ['backend.fake_login'] });
    assert.deepEqual(buildMeasures({}), {});
    assert.deepEqual(buildMeasures(null), {});
    assert.deepEqual(buildMeasures({ usesPlatform: 'x', needsBackend: 'y', findings: ['a'] }), {});
});

test('saveBuildNotes stores the cleaned notes best effort and never throws, also when the column is missing (warns once)', async () => {
    _resetNotesWarning();
    const seen = [];
    const ok = { from: (t) => makeBuilder(t, (q) => { seen.push(q); return { data: null, error: null }; }) };
    assert.equal(await saveBuildNotes(ok, 'p1', [{ code: 'device', text: 'Data stays on this phone.' }, { code: 'evil', text: 'x' }]), true);
    assert.equal(seen[0].table, 'projects');
    assert.deepEqual(seen[0].payload, { build_notes: [{ code: 'device', text: 'Data stays on this phone.' }] });
    assert.equal(await saveBuildNotes(ok, 'p1', []), false); // nothing to say: no write
    assert.equal(seen.length, 1);
    const missing = { from: (t) => makeBuilder(t, () => ({ data: null, error: { code: '42703', message: 'column "build_notes" of relation "projects" does not exist' } })) };
    const warn = console.warn; let warned = 0; console.warn = () => { warned++; };
    try {
        assert.equal(await saveBuildNotes(missing, 'p1', [{ code: 'device', text: 'x' }]), false);
        assert.equal(await saveBuildNotes(missing, 'p1', [{ code: 'device', text: 'x' }]), false);
    } finally { console.warn = warn; }
    assert.equal(warned, 1);
    const boom = { from: () => { throw new Error('down'); } };
    assert.equal(await saveBuildNotes(boom, 'p1', [{ code: 'device', text: 'x' }]), false);
});
