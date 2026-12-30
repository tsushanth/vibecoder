import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { SUPPORTED_LOCALES } from './locales.ts';

const load = (l: string) => JSON.parse(readFileSync(new URL(`./messages/parts/slides.${l}.json`, import.meta.url), 'utf8')) as { slides: Record<string, unknown> };
const flat = (o: Record<string, unknown>, p = ''): Record<string, string> =>
  Object.entries(o).reduce<Record<string, string>>((acc, [k, v]) => (v && typeof v === 'object' ? { ...acc, ...flat(v as Record<string, unknown>, `${p}${k}.`) } : { ...acc, [`${p}${k}`]: String(v) }), {});
const en = flat(load('en').slides);
// "App" and "Slides" are the words many languages use as they are
const SAME_OK = new Set(['picker.app', 'picker.slides']);

test('the request loader includes the slides part', () => {
  assert.match(readFileSync(new URL('./request.ts', import.meta.url), 'utf8'), /'slides'[,\]][^;]*as const/);
});

test('English is the owner-approved wording, word for word', () => {
  assert.deepEqual(en, {
    'picker.app': 'App',
    'picker.slides': 'Slides',
    hint: 'What is the deck for? Who will see it?',
    outlineTitle: 'Your slide outline',
    build: 'Build slides',
    present: 'Present',
    downloadPptx: 'Download PowerPoint',
    downloadPdf: 'Download PDF',
    'errors.build': 'The slides could not be made. Please try again.',
    'errors.change': 'Could not apply the change to the slides. Please try again.',
    'errors.pdf': 'The PDF could not be made right now. Please try again.',
    'errors.notDeck': 'This project is not a slide deck',
    'doc.attach': 'Attach a document',
    'doc.hint': 'PDF, PowerPoint, Word or text. We use only its text to build; the file is not kept.',
    'doc.errors.type': 'Please attach a PDF, PowerPoint (.pptx), Word (.docx) or text file.',
    'doc.errors.tooLarge': 'That document is too large. Please attach one under 10 MB.',
    'doc.errors.unreadable': 'The document could not be read. Please try another file.',
    'doc.errors.empty': 'No text was found in that document (a scanned PDF has none). Please try another file.',
    'ready.title': 'Your slides are ready',
    'ready.newDeck': 'Start a new deck',
  });
});

for (const l of SUPPORTED_LOCALES) {
  test(`slides part in ${l}: same keys as English, translated, file types kept`, () => {
    const got = flat(load(l).slides);
    assert.deepEqual(Object.keys(got).sort(), Object.keys(en).sort());
    for (const [k, v] of Object.entries(en)) {
      if (l !== 'en' && !SAME_OK.has(k)) assert.notEqual(got[k], v, `${l} ${k} is still English`);
      for (const token of ['.pptx', '.docx', '10']) if (v.includes(token)) assert.ok(got[k].includes(token), `${l} ${k} keeps ${token}`);
    }
  });
}
