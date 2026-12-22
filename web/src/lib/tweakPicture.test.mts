import test from 'node:test';
import assert from 'node:assert/strict';
import { base64Of, pictureProblem, MAX_PICTURE_BYTES } from './tweakPicture.ts';

test('only pictures the builder reads, up to its limit', () => {
  assert.equal(pictureProblem({ type: 'image/png', size: 10 }), null);
  assert.equal(pictureProblem({ type: 'image/heic', size: 10 }), 'parity.picture.error.type');
  assert.equal(pictureProblem({ type: 'image/svg+xml', size: 10 }), 'parity.picture.error.type');
  assert.equal(pictureProblem({ type: 'image/jpeg', size: MAX_PICTURE_BYTES + 1 }), 'parity.picture.error.size');
});

test('base64 is taken from an image data URL only', () => {
  assert.equal(base64Of('data:image/png;base64,iVBOR='), 'iVBOR=');
  assert.equal(base64Of('data:text/html;base64,PGh0'), null);
  assert.equal(base64Of(42), null);
});
