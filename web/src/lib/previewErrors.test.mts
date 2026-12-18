import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { addPreviewError, readPreviewMessage, reporterScript, reportingUrl, shortError, withErrorReporter, MAX_PREVIEW_ERRORS } from './previewErrors.ts';

test('the inline copy carries the same reporter as the deploy server', async () => {
  const server = await import('../../../deploy-server/previewErrors.js');
  for (const inline of [true, false]) {
    assert.equal(reporterScript(['https://vibebuild.cc'], { inline }), server.reporterScript(['https://vibebuild.cc'], { inline }));
  }
});

test('the reporter is put ahead of the app, for this builder only', () => {
  const html = withErrorReporter('<!doctype html><html><head><script>app()</script></head></html>', 'https://vibebuild.cc');
  assert.ok(html.indexOf('preview-hello') < html.indexOf('app()'));
  assert.ok(html.startsWith('<!doctype html><html><head><script>'));
  assert.ok(html.includes('var ok=["https://vibebuild.cc"],inline=true'));
});

test('a site frame is asked to report, keeping its address', () => {
  assert.equal(reportingUrl('https://preview-abc.vibebuild.cc/'), 'https://preview-abc.vibebuild.cc/?vbpreview=1');
});

test('only a well formed message is read, flattened and bounded', () => {
  for (const bad of [null, 'x', 5, {}, { vb: 'other', message: 'm' }, { vb: 'preview-error' }, { vb: 'preview-error', message: 7 }, { vb: 'preview-error', message: ' \n ' }]) {
    assert.equal(readPreviewMessage(bad), null, JSON.stringify(bad));
  }
  assert.deepEqual(readPreviewMessage({ vb: 'preview-error', message: 'a\nb\u202e c', after: 3, extra: 1 }), { message: 'a b  c', after: '' });
  const long = readPreviewMessage({ vb: 'preview-error', message: 'x'.repeat(5000), after: 'y'.repeat(500) });
  assert.equal(long?.message.length, 300);
  assert.equal(long?.after.length, 60);
});

test('errors are listed once each and bounded', () => {
  let list = addPreviewError([], { message: 'a', after: '' });
  assert.equal(addPreviewError(list, { message: 'a', after: 'Save' }), list);
  for (let i = 0; i < 20; i++) list = addPreviewError(list, { message: `e${i}`, after: '' });
  assert.equal(list.length, MAX_PREVIEW_ERRORS);
});

test('the line put in the change is short and without the browser prefix', () => {
  assert.equal(shortError({ message: 'Uncaught TypeError: x is null', after: '' }), 'TypeError: x is null');
  assert.equal(shortError({ message: 'z'.repeat(300), after: '' }).length, 120);
});

test('every language has the five strings of the error bar', () => {
  for (const l of ['en', 'de', 'es', 'fr', 'hi', 'it', 'ja', 'ko', 'pt', 'zh', 'zh-TW', 'zh-HK']) {
    const e = JSON.parse(readFileSync(new URL(`../i18n/messages/parts/create.${l}.json`, import.meta.url), 'utf8')).create.preview.error;
    assert.deepEqual(Object.keys(e).sort(), ['count', 'dismiss', 'fix', 'request', 'title'], l);
    assert.ok(e.request.includes('{error}') && e.count.includes('{count'), l);
  }
});
