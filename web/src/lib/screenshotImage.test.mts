import test from 'node:test';
import assert from 'node:assert/strict';
import {
  checkImageFile, resolveType, imageFromTransfer, fitWithin, buildPrompt, prepareScreenshot,
  MAX_INPUT_BYTES, MAX_BASE64_CHARS, MAX_WIDTH, MAX_HEIGHT, type ImageEnv,
} from './screenshotImage.ts';
import { DEFAULT_BUILD_PROMPT, NOTE_MAX } from './fromScreenshotCopy.ts';

const f = (type: string, size = 1000, name = 'x') => ({ type, size, name });

test('the four supported types pass; HEIC, SVG, PDF and text are refused', () => {
  for (const t of ['image/png', 'image/jpeg', 'image/webp', 'image/gif']) assert.deepEqual(checkImageFile(f(t)), { ok: true, type: t });
  for (const t of ['image/heic', 'image/heif', 'image/svg+xml', 'application/pdf', 'text/plain']) assert.deepEqual(checkImageFile(f(t)), { ok: false, reason: 'type' });
});

test('image/jpg is treated as jpeg; an empty type falls back to the file extension', () => {
  assert.equal(resolveType(f('image/jpg')), 'image/jpeg');
  assert.equal(resolveType(f('', 10, 'Shot.PNG')), 'image/png');
  assert.equal(resolveType(f('', 10, 'notes.txt')), '');
  assert.deepEqual(checkImageFile(f('', 10, 'a.heic')), { ok: false, reason: 'type' });
});

test('the size limit is 15 MB: exactly 15 MB passes, one byte over fails, zero is empty', () => {
  assert.equal(MAX_INPUT_BYTES, 15 * 1024 * 1024);
  assert.equal(checkImageFile(f('image/png', MAX_INPUT_BYTES)).ok, true);
  assert.deepEqual(checkImageFile(f('image/png', MAX_INPUT_BYTES + 1)), { ok: false, reason: 'size' });
  assert.deepEqual(checkImageFile(f('image/png', 0)), { ok: false, reason: 'empty' });
});

test('a pasted screenshot is found among clipboard items; text items are ignored', () => {
  const shot = f('image/png');
  const data = {
    items: [
      { kind: 'string', type: 'text/plain', getAsFile: () => null },
      { kind: 'file', type: 'image/png', getAsFile: () => shot },
    ],
  };
  assert.equal(imageFromTransfer(data), shot);
});

test('a pasted text-only clipboard gives no picture, so pasting into the note box still works', () => {
  assert.equal(imageFromTransfer({ items: [{ kind: 'string', type: 'text/plain', getAsFile: () => null }], files: [] }), null);
  assert.equal(imageFromTransfer(null), null);
  assert.equal(imageFromTransfer({}), null);
});

test('a dropped file list is read, the first picture wins, non-pictures are skipped', () => {
  const pdf = f('application/pdf');
  const png = f('image/png', 5, 'a.png');
  const jpg = f('image/jpeg', 5, 'b.jpg');
  assert.equal(imageFromTransfer({ files: [pdf, png, jpg] }), png);
  assert.equal(imageFromTransfer({ files: [pdf] }), null);
});

test('an image item whose file is null does not hide a usable file in the list', () => {
  const png = f('image/png');
  assert.equal(imageFromTransfer({ items: [{ kind: 'file', type: 'image/png', getAsFile: () => null }], files: [png] }), png);
});

test('fitWithin never enlarges, keeps the ratio, and respects both limits', () => {
  assert.deepEqual(fitWithin(800, 600), { width: 800, height: 600 });
  assert.deepEqual(fitWithin(3200, 1600), { width: MAX_WIDTH, height: 800 });
  assert.deepEqual(fitWithin(1280, 6400), { width: 640, height: MAX_HEIGHT });
  const big = fitWithin(10000, 10000);
  assert.ok(big.width <= MAX_WIDTH && big.height <= MAX_HEIGHT);
  assert.equal(big.width, big.height);
  assert.deepEqual(fitWithin(0, 0), { width: 1, height: 1 });
  assert.deepEqual(fitWithin(10000, 1), { width: MAX_WIDTH, height: 1 });
});

test('the build description is the default instruction, plus a tidy note when there is one', () => {
  assert.equal(buildPrompt(''), DEFAULT_BUILD_PROMPT);
  assert.equal(buildPrompt(null), DEFAULT_BUILD_PROMPT);
  assert.equal(buildPrompt('   \n '), DEFAULT_BUILD_PROMPT);
  assert.equal(buildPrompt('  dark   mode\nplease '), `${DEFAULT_BUILD_PROMPT} Also: dark mode please`);
  const long = buildPrompt('x'.repeat(5000));
  assert.ok(long.length < 2000);
  assert.equal(long.length, DEFAULT_BUILD_PROMPT.length + ' Also: '.length + NOTE_MAX);
});

function fakeEnv(opts: { w?: number; h?: number; base64?: string; throwDecode?: boolean; throwEncode?: boolean } = {}) {
  const calls: { decode: number; encode: Array<[number, number]> } = { decode: 0, encode: [] };
  const env: ImageEnv = {
    async decode() { calls.decode++; if (opts.throwDecode) throw new Error('bad'); return { width: opts.w ?? 3200, height: opts.h ?? 1600 }; },
    async encode(_f, w, h) { calls.encode.push([w, h]); if (opts.throwEncode) throw new Error('bad'); return opts.base64 ?? 'QUJD'; },
  };
  return { env, calls };
}
const file = (type = 'image/png', size = 100) => ({ type, size, name: 'a' }) as unknown as File;

test('prepareScreenshot shrinks to the limits and returns the encoded picture', async () => {
  const { env, calls } = fakeEnv();
  const r = await prepareScreenshot(file(), env);
  assert.deepEqual(r, { ok: true, base64: 'QUJD', width: MAX_WIDTH, height: 800 });
  assert.deepEqual(calls.encode, [[MAX_WIDTH, 800]]);
});

test('a refused file is never decoded', async () => {
  const { env, calls } = fakeEnv();
  assert.deepEqual(await prepareScreenshot(file('image/heic'), env), { ok: false, reason: 'type' });
  assert.deepEqual(await prepareScreenshot(file('image/png', MAX_INPUT_BYTES + 1), env), { ok: false, reason: 'size' });
  assert.equal(calls.decode, 0);
});

test('a picture that cannot be decoded or encoded is reported as unreadable, not thrown', async () => {
  assert.deepEqual(await prepareScreenshot(file(), fakeEnv({ throwDecode: true }).env), { ok: false, reason: 'unreadable' });
  assert.deepEqual(await prepareScreenshot(file(), fakeEnv({ throwEncode: true }).env), { ok: false, reason: 'unreadable' });
  assert.deepEqual(await prepareScreenshot(file(), fakeEnv({ w: 0, h: 0 }).env), { ok: false, reason: 'unreadable' });
  assert.deepEqual(await prepareScreenshot(file(), fakeEnv({ base64: '' }).env), { ok: false, reason: 'unreadable' });
});

test('an encoded picture longer than the API cap is refused as too large', async () => {
  const r = await prepareScreenshot(file(), fakeEnv({ base64: 'A'.repeat(MAX_BASE64_CHARS + 1) }).env);
  assert.deepEqual(r, { ok: false, reason: 'size' });
});
