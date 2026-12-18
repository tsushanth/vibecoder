import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { COLLAB_CAPABILITIES, SELF_TEST_CAPABILITY, changedApp, readSelfTest, readNextSteps, readNotes, readReply, readSummary, versionAfter } from './collaborator.ts';
import { SUPPORTED_LOCALES } from '../i18n/locales.ts';

test('the site says it can show notes, an answer and next steps, and nothing it cannot', () => {
  assert.deepEqual([...COLLAB_CAPABILITIES], ['notes', 'answer', 'nextSteps']);
});

const step = (id: string) => ({ id, label: `Label ${id}`, prompt: `Prompt ${id}` });

test('next steps: well-formed items only, trimmed, at most three, no repeated id', () => {
  assert.deepEqual(readNextSteps([{ id: ' dark_mode ', label: ' Add a dark mode ', prompt: ' Add it. ', extra: 1 }]), [{ id: 'dark_mode', label: 'Add a dark mode', prompt: 'Add it.' }]);
  assert.deepEqual(readNextSteps([step('a'), step('b'), step('c'), step('d'), step('e')]), [step('a'), step('b'), step('c')]);
  // malformed items are dropped before the cap, so three good ones after bad ones still show
  const bad = [null, 7, 'x', [], {}, { id: 'a' }, { id: '', label: 'l', prompt: 'p' }, { id: 'a', label: '  ', prompt: 'p' }, { id: 'a', label: 'l', prompt: '' }, { id: 1, label: 'l', prompt: 'p' }, { id: 'a', label: 'l', prompt: 2 }];
  assert.deepEqual(readNextSteps([...bad, step('x'), step('y'), step('z'), step('w')]), [step('x'), step('y'), step('z')]);
  assert.deepEqual(readNextSteps([step('a'), step('a'), step('b')]), [step('a'), step('b')]);
});

test('next steps: nothing, or something that is not a list, is an empty list and never throws', () => {
  for (const raw of [undefined, null, '', 'text', 7, {}, { 0: step('a') }, [], [null]]) assert.deepEqual(readNextSteps(raw), [], JSON.stringify(raw));
});

test('summary: real words or nothing', () => {
  assert.equal(readSummary(' One line. '), 'One line.');
  for (const raw of [undefined, null, '', '  ', 4, {}]) assert.equal(readSummary(raw), undefined);
});

test('notes: only real words are kept; an unchanged app has no "what changed"', () => {
  assert.deepEqual(readNotes({ changed: ' A list. ', unchecked: 'Not tried.', next: '', other: 'x' }), { changed: 'A list.', unchecked: 'Not tried.' });
  assert.deepEqual(readNotes({ changed: 'x', unchecked: 'u', unchanged: true }), { unchecked: 'u', unchanged: true });
  assert.deepEqual(readNotes({ unchanged: true }), { unchanged: true });
  for (const raw of [undefined, null, 'text', 7, {}, { changed: 7 }, { next: '  ' }]) assert.equal(readNotes(raw), null, JSON.stringify(raw));
});

test('a reply is its words, or nothing', () => {
  assert.equal(readReply(' Hello. '), 'Hello.');
  for (const raw of [undefined, '', '   ', 3, {}]) assert.equal(readReply(raw), null);
});

test('only a turn that changed the app makes a version', () => {
  const turns = [{ done: true }, { done: true, reply: 'Press Publish.' }, { done: true, notes: { unchanged: true } }, { done: false }, { done: true, notes: { changed: 'x' } }, { done: null }];
  assert.deepEqual(turns.map(changedApp), [true, false, false, false, true, false]);
  assert.equal(versionAfter(turns, 0), 2);
  assert.equal(versionAfter(turns, 4), 3);
});

const part = (l: string) => JSON.parse(readFileSync(new URL(`../i18n/messages/parts/create.${l}.json`, import.meta.url), 'utf8')).create;

for (const l of SUPPORTED_LOCALES) {
  test(`${l}: has the notes headings and the reply hint in its own words`, () => {
    const mine = part(l); const en = part('en');
    assert.deepEqual(Object.keys(mine.notes), ['built', 'changed', 'unchanged', 'unchecked', 'next', 'tryYourself', 'tested', 'failed', 'untested', 'passed', 'repaired', 'notWorking', 'machine']);
    for (const v of [...Object.values(mine.notes), mine.answer.hint]) assert.ok(typeof v === 'string' && v.trim().length > 0);
    if (l !== 'en') {
      for (const k of Object.keys(en.notes)) assert.notEqual(mine.notes[k], en.notes[k], k);
      assert.notEqual(mine.answer.hint, en.answer.hint);
    }
  });
}

test('every key the components ask for exists', () => {
  const view = readFileSync(new URL('../components/builder/BuildNotesView.tsx', import.meta.url), 'utf8');
  const used = [...view.matchAll(/t\('([a-z]+)'\)/g)].map((m) => m[1]);
  assert.ok(used.length >= 5);
  for (const k of used) assert.ok(part('en').notes[k], k);
});

test('self-test list: the site asks for it separately, and only well-formed lines are kept', () => {
  assert.equal(SELF_TEST_CAPABILITY, 'selfTest');
  assert.equal(readSelfTest(null), null);
  assert.equal(readSelfTest({ tested: [], failed: [], untested: [] }), null, 'an empty list shows nothing');
  const list = readSelfTest({
    lang: 'es', machine: true, headings: { tested: 'ignored' },
    tested: [{ status: 'passed', text: ' Abre bien. ' }, { status: 'repaired', text: 'Arreglado: guardar.' }, { status: 'verified', text: 'never' }, { status: 'passed', text: '  ' }],
    failed: [{ status: 'not_repaired', text: 'Borrar no funcionó.' }, { status: 'passed', text: 'wrong block' }, null],
    untested: ['Pagos.', '', 3],
  });
  assert.deepEqual(list, {
    tested: [{ status: 'passed', text: 'Abre bien.' }, { status: 'repaired', text: 'Arreglado: guardar.' }],
    failed: [{ status: 'not_repaired', text: 'Borrar no funcionó.' }],
    untested: ['Pagos.'], machine: true, lang: 'es',
  });
  assert.equal(readSelfTest({ untested: ['Payments.'] })?.machine, false);
});

test('self-test headings exist in every site language', () => {
  for (const locale of SUPPORTED_LOCALES) {
    const notes = JSON.parse(readFileSync(new URL(`../i18n/messages/parts/create.${locale}.json`, import.meta.url), 'utf8')).create.notes;
    for (const key of ['tryYourself', 'tested', 'failed', 'untested', 'passed', 'repaired', 'notWorking', 'machine']) assert.ok(typeof notes[key] === 'string' && notes[key].trim(), `${locale}: create.notes.${key}`);
  }
});
