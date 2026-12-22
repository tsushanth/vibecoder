import test from 'node:test';
import assert from 'node:assert/strict';
import { readPickMessage, scopedChange, textChange, colourChange, toHex, elementLabel } from './visualEdit.ts';

const el = { tag: 'h1', text: 'Fresh bread', path: 'header > h1.title', html: '<h1 class="title">Fresh bread</h1>', color: 'rgb(17, 17, 17)', bg: 'rgba(0, 0, 0, 0)' };

test('pick messages: only well-formed ones, cleaned and bounded', () => {
  assert.deepEqual(readPickMessage({ vb: 'picked', ...el }), el);
  assert.equal(readPickMessage({ vb: 'preview-error', message: 'x' }), null);
  assert.equal(readPickMessage({ vb: 'picked', tag: '<script>' }), null);
  assert.equal(readPickMessage(null), null);
  const long = readPickMessage({ vb: 'picked', tag: 'P', text: 'a\u202e'.repeat(500), html: 'x'.repeat(5000) })!;
  assert.equal(long.tag, 'p'); assert.ok(long.text.length <= 200 && !long.text.includes('\u202e')); assert.equal(long.html.length, 500);
});

test('scoped words name the element and never pass the limit', () => {
  const w = scopedChange('make it bigger', el);
  assert.ok(w.startsWith('make it bigger\n\nChange only this one element'));
  assert.ok(w.includes('Where: header > h1.title') && w.includes('Its HTML: <h1'));
  assert.ok(scopedChange('w'.repeat(1990), el).length <= 2000);
  assert.ok(scopedChange('w'.repeat(1800), { ...el, html: 'h'.repeat(500) }).length <= 2000);
  assert.ok(textChange(el, '  Warm   bread ').includes('from "Fresh bread" to "Warm bread"'));
  assert.ok(colourChange(el, 'background', '#FF0000').includes('background colour of this element #ff0000'));
  assert.ok(colourChange(el, 'text', 'red; evil').includes('#000000'));
  assert.equal(elementLabel(el), '<h1> “Fresh bread”');
});

test('computed colours to hex', () => {
  assert.equal(toHex('rgb(17, 17, 17)'), '#111111');
  assert.equal(toHex('rgba(0, 0, 0, 0)', '#ffffff'), '#ffffff');
  assert.equal(toHex('rgba(255, 0, 10, 0.5)'), '#ff000a');
  assert.equal(toHex('blue', '#123456'), '#123456');
});
