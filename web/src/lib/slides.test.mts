import test from 'node:test';
import assert from 'node:assert/strict';
import { checkSourceFile, downloadErrorKey, downloadName, loadModes, MAX_SOURCE_BYTES, MODES_OFF, SOURCE_ACCEPT, slidesErrorKey, sourceErrorKey } from './slides.ts';

test('modes: what the API says, and both off on any trouble', async () => {
  assert.deepEqual(await loadModes(async () => ({ slides: true, sourceDoc: false })), { slides: true, sourceDoc: false, quickEdit: false, dataDash: false, aabExport: false });
  assert.deepEqual(await loadModes(async () => ({ slides: false, sourceDoc: false, quickEdit: true })), { slides: false, sourceDoc: false, quickEdit: true, dataDash: false, aabExport: false });
  assert.deepEqual(await loadModes(async () => ({ slides: false, sourceDoc: false, aabExport: true })), { slides: false, sourceDoc: false, quickEdit: false, dataDash: false, aabExport: true });
  assert.deepEqual(await loadModes(async () => ({ slides: false, sourceDoc: false, aabExport: 'true' })), MODES_OFF);
  assert.deepEqual(await loadModes(async () => ({ slides: false, sourceDoc: false, quickEdit: 'true' })), MODES_OFF);
  assert.deepEqual(await loadModes(async () => ({ slides: 'true', sourceDoc: 1 })), MODES_OFF);
  assert.deepEqual(await loadModes(async () => { throw Object.assign(new Error('HTTP 404'), { status: 404 }); }), MODES_OFF);
  assert.deepEqual(await loadModes(async () => null), MODES_OFF);
  assert.deepEqual(await loadModes(async () => 'oops'), MODES_OFF);
});

test('modes: the development override is ignored outside development', async () => {
  const get = async () => ({ slides: false, sourceDoc: false });
  assert.deepEqual(await loadModes(get, 'slides,sourceDoc', true), { slides: true, sourceDoc: true, quickEdit: false, dataDash: false, aabExport: false });
  assert.deepEqual(await loadModes(get, 'slides', true), { slides: true, sourceDoc: false, quickEdit: false, dataDash: false, aabExport: false });
  assert.deepEqual(await loadModes(get, 'quickEdit', true), { slides: false, sourceDoc: false, quickEdit: true, dataDash: false, aabExport: false });
  assert.deepEqual(await loadModes(get, 'slides,sourceDoc', false), MODES_OFF);
  assert.deepEqual(await loadModes(get, 'aabExport', true), { slides: false, sourceDoc: false, quickEdit: false, dataDash: false, aabExport: true });
  assert.deepEqual(await loadModes(get, 'dataDash', true), { slides: false, sourceDoc: false, quickEdit: false, dataDash: true, aabExport: false });
});

test('document check: type and size before sending', () => {
  for (const n of ['a.pdf', 'B.PPTX', 'c.docx', 'd.txt', 'e.md', 'f.csv']) assert.equal(checkSourceFile(n, 100), null, n);
  for (const n of ['a.doc', 'b.ppt', 'c.png', 'noext', '', 'x.pdf.exe']) assert.equal(checkSourceFile(n, 100), 'source_type', n);
  assert.equal(checkSourceFile('a.pdf', MAX_SOURCE_BYTES), null);
  assert.equal(checkSourceFile('a.pdf', MAX_SOURCE_BYTES + 1), 'source_too_large');
  assert.equal(checkSourceFile('a.txt', 0), 'source_empty');
  assert.equal(SOURCE_ACCEPT, '.pdf,.pptx,.docx,.txt,.md,.csv');
});

test('document refusals map to the approved messages; source_missing reads as unreadable', () => {
  assert.equal(sourceErrorKey('source_type'), 'slides.doc.errors.type');
  assert.equal(sourceErrorKey('source_too_large'), 'slides.doc.errors.tooLarge');
  assert.equal(sourceErrorKey('source_unreadable'), 'slides.doc.errors.unreadable');
  assert.equal(sourceErrorKey('source_missing'), 'slides.doc.errors.unreadable');
  assert.equal(sourceErrorKey('source_empty'), 'slides.doc.errors.empty');
  assert.equal(sourceErrorKey('prompt_url'), null);
  assert.equal(sourceErrorKey(undefined), null);
});

test('server lines for decks are shown translated; other messages pass through', () => {
  assert.equal(slidesErrorKey('The slides could not be made. Please try again.'), 'slides.errors.build');
  assert.equal(slidesErrorKey('Could not apply the change to the slides. Please try again.'), 'slides.errors.change');
  assert.equal(slidesErrorKey('The PDF could not be made right now. Please try again.'), 'slides.errors.pdf');
  assert.equal(slidesErrorKey('This project is not a slide deck'), 'slides.errors.notDeck');
  assert.equal(slidesErrorKey('Something else'), null);
  assert.equal(slidesErrorKey(null), null);
});

test('downloads: error keys and file names', () => {
  assert.equal(downloadErrorKey('pdf', 502, 'pdf_failed'), 'slides.errors.pdf');
  assert.equal(downloadErrorKey('pdf', 503, 'busy'), 'slides.errors.pdf');
  assert.equal(downloadErrorKey('pptx', 500, 'server_error'), 'slides.errors.build');
  assert.equal(downloadErrorKey('pptx', 404, 'not_a_deck'), 'slides.errors.notDeck');
  assert.equal(downloadErrorKey('pdf', 404, 'not_found'), 'slides.errors.pdf');
  assert.equal(downloadName('attachment; filename="team-update.pptx"', 'pptx'), 'team-update.pptx');
  assert.equal(downloadName(null, 'pdf'), 'slides.pdf');
  assert.equal(downloadName('attachment; filename="../../x y.pdf"', 'pdf'), 'slides.pdf');
});
