// Quick edit (server PR #711): request body, response mapping, the text size steps and the picked size.
import test from 'node:test';
import assert from 'node:assert/strict';
import { applySet, inverseSet, mapQuickEditResponse, parseSize, quickEditBody, requestQuickEdit, sizeChange, stepSize } from './quickEdit.ts';
import { readPickMessage } from './visualEdit.ts';

const el = { tag: 'h1', text: 'Fresh bread', path: 'header > h1.title', html: '<h1 class="title">Fresh bread</h1>', color: 'rgb(17, 17, 17)', bg: 'rgba(0, 0, 0, 0)' };

test('picked size: parsed when it is px, left out otherwise', () => {
  assert.equal(readPickMessage({ vb: 'picked', ...el, size: '24px' })!.size, '24px');
  assert.equal(readPickMessage({ vb: 'picked', ...el, size: '13.5px' })!.size, '13.5px');
  assert.ok(!('size' in readPickMessage({ vb: 'picked', ...el })!));
  assert.ok(!('size' in readPickMessage({ vb: 'picked', ...el, size: '2em' })!));
  assert.ok(!('size' in readPickMessage({ vb: 'picked', ...el, size: 'calc(1px); x' })!));
  assert.equal(parseSize('24px'), 24);
  assert.equal(parseSize('13.5px'), 14);
  assert.equal(parseSize('4px'), 8);
  assert.equal(parseSize('200px'), 96);
  assert.equal(parseSize(undefined), null);
  assert.equal(parseSize(''), null);
  assert.equal(parseSize('1.2em'), null);
  assert.equal(parseSize('0px'), null);
});

test('size steps: 2 px a press, kept within 8-96', () => {
  assert.equal(stepSize(24, 1), 26);
  assert.equal(stepSize(24, -1), 22);
  assert.equal(stepSize(9, -1), 8);
  assert.equal(stepSize(8, -1), 8);
  assert.equal(stepSize(95, 1), 96);
  assert.equal(stepSize(96, 1), 96);
});

test('request body: element tag and current text, only valid values set', () => {
  assert.deepEqual(quickEditBody(el, 'Fresh bread', { text: '  Warm   bread ' }), { element: { tag: 'h1', text: 'Fresh bread' }, set: { text: 'Warm bread' } });
  assert.deepEqual(quickEditBody(el, 'Warm bread', { color: '#FF0000' }), { element: { tag: 'h1', text: 'Warm bread' }, set: { color: '#ff0000' } });
  assert.deepEqual(quickEditBody(el, 'x', { background: '#00ff00', fontSize: 25.6 }), { element: { tag: 'h1', text: 'x' }, set: { background: '#00ff00', fontSize: 26 } });
  assert.deepEqual(quickEditBody(el, 'x', { fontSize: 200 })!.set, { fontSize: 96 });
  assert.equal(quickEditBody(el, 'x', { color: 'red; evil' }), null);
  assert.equal(quickEditBody(el, 'x', { text: '   ' }), null);
  assert.equal(quickEditBody(el, 'x', {}), null);
  assert.equal(quickEditBody(el, 'y'.repeat(400), { text: 'z' })!.element.text.length, 300);
});

test('undo: the inverse edit from the remembered values', () => {
  const before = { text: 'Fresh bread', color: '#111111', background: '#ffffff', fontSize: 24 };
  assert.deepEqual(inverseSet(before, { text: 'Warm bread' }), { text: 'Fresh bread' });
  assert.deepEqual(inverseSet(before, { color: '#ff0000' }), { color: '#111111' });
  assert.deepEqual(inverseSet(before, { background: '#000000' }), { background: '#ffffff' });
  assert.deepEqual(inverseSet(before, { fontSize: 26 }), { fontSize: 24 });
  assert.deepEqual(inverseSet({ ...before, fontSize: null }, { fontSize: 26 }), {});
  assert.deepEqual(applySet(before, { text: 'Warm bread', fontSize: 26 }), { ...before, text: 'Warm bread', fontSize: 26 });
});

test('responses: saved, unchanged, not editable, failed', () => {
  assert.deepEqual(mapQuickEditResponse(200, { success: true, commitSha: 'abc', bundle: 'UEsDB', previewUrl: 'https://x.vibebuild.cc' }), { kind: 'saved', bundle: 'UEsDB', commitSha: 'abc', previewUrl: 'https://x.vibebuild.cc' });
  assert.deepEqual(mapQuickEditResponse(200, { success: true, bundle: 'UEsDB' }), { kind: 'saved', bundle: 'UEsDB' });
  assert.deepEqual(mapQuickEditResponse(200, { success: true, unchanged: true }), { kind: 'unchanged' });
  assert.deepEqual(mapQuickEditResponse(200, { success: true }), { kind: 'failed' });
  assert.deepEqual(mapQuickEditResponse(409, { code: 'not_editable' }), { kind: 'not_editable' });
  assert.deepEqual(mapQuickEditResponse(502, { code: 'save_failed' }), { kind: 'failed' });
  assert.deepEqual(mapQuickEditResponse(503, { code: 'busy' }), { kind: 'failed' });
  assert.deepEqual(mapQuickEditResponse(404, { code: 'not_found' }), { kind: 'failed' });
  assert.deepEqual(mapQuickEditResponse(401, null), { kind: 'failed' });
  assert.deepEqual(mapQuickEditResponse(0, undefined), { kind: 'failed' });
});

test('request: posts to the project route and maps thrown error answers', async () => {
  const body = quickEditBody(el, 'Fresh bread', { color: '#ff0000' })!;
  let seen: { path: string; body: unknown } | null = null;
  const ok = await requestQuickEdit(async (path, b) => { seen = { path, body: b }; return { success: true, bundle: 'B', commitSha: 'c1' }; }, 'p 1', body);
  assert.deepEqual(seen, { path: '/api/projects/p%201/quick-edit', body });
  assert.deepEqual(ok, { kind: 'saved', bundle: 'B', commitSha: 'c1' });
  const thrown = (status: number, data: unknown) => async () => { throw Object.assign(new Error('x'), { status, data }); };
  assert.deepEqual(await requestQuickEdit(thrown(409, { code: 'not_editable' }), 'p', body), { kind: 'not_editable' });
  assert.deepEqual(await requestQuickEdit(thrown(503, { code: 'busy' }), 'p', body), { kind: 'failed' });
  assert.deepEqual(await requestQuickEdit(async () => { throw new TypeError('network'); }, 'p', body), { kind: 'failed' });
});

test('"Send as a change" for a size names the element', () => {
  const w = sizeChange(el, 26);
  assert.ok(w.startsWith('Make the text size of this element 26px.\n\nChange only this one element'));
  assert.ok(w.includes('Where: header > h1.title'));
});
