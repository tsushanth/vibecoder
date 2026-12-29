import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { slidesEnabled, wantsSlides, outlineFrom, deckFromBundle, deckToPptx, pptxName, SLIDES_OUTLINE_SYSTEM } from '../../lib/slides.js';
import { normalizeDeck, DECK_FILE } from '../../lib/slidesDeck.js';
import { writeZip, readZip, STORED_LIMITS } from '../../lib/zipKit.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const deck = {
    title: 'Coffee plan', theme: 'ocean', accent: '#ff8800',
    slides: [
        { layout: 'title', title: 'Bean There', subtitle: 'A coffee shop', notes: 'Say hello.' },
        { layout: 'bullets', title: 'Why now', bullets: ['Traffic up', 'No cafe nearby'], notes: 'Two reasons.' },
        { layout: 'two_column', title: 'Plan', left: { heading: 'Y1', bullets: ['Open'] }, right: { heading: 'Y2', bullets: ['Grow'] } },
        { layout: 'chart', title: 'Sales', chart: { type: 'bar', labels: ['Q1', 'Q2'], values: [1, 2], unit: 'k' } },
        { layout: 'chart', title: 'Mix', chart: { type: 'pie', labels: ['A', 'B'], values: [60, 40] } },
        { layout: 'chart', title: 'Trend', chart: { type: 'line', labels: ['J', 'F', 'M'], values: [3, 1, 2] } },
        { layout: 'stat', title: 'Margin', stat: '62%', label: 'on drinks' },
        { layout: 'quote', quote: 'Best in town', by: 'A regular' },
        { layout: 'section', title: 'Next' },
        { layout: 'closing', title: 'Thanks <&>' },
    ],
};
const bundleOf = (files) => writeZip(Object.entries(files).map(([p, d]) => ({ path: p, data: Buffer.from(d) }))).toString('base64');

test('the API copy of the deck format is the worker file, byte for byte', (t) => {
    const worker = path.join(here, '../../../worker/lib/slides/deck.js');
    if (!fs.existsSync(worker)) return t.skip('worker folder not present');
    assert.equal(fs.readFileSync(path.join(here, '../../lib/slidesDeck.js'), 'utf8'), fs.readFileSync(worker, 'utf8'));
});

test('switch: off unless SLIDES_MODE_ENABLED=true; wantsSlides needs outputType slides', () => {
    assert.equal(slidesEnabled({}), false);
    assert.equal(slidesEnabled({ SLIDES_MODE_ENABLED: '1' }), false);
    assert.equal(wantsSlides({ outputType: 'slides' }, {}), false);
    assert.equal(wantsSlides({ outputType: 'slides' }, { SLIDES_MODE_ENABLED: 'true' }), true);
    assert.equal(wantsSlides({ outputType: 'app' }, { SLIDES_MODE_ENABLED: 'true' }), false);
    assert.ok(SLIDES_OUTLINE_SYSTEM.includes('"features"'));
});

test('outlineFrom keeps the slide titles of a plan', () => {
    assert.deepEqual(outlineFrom({ features: [' Intro ', '', 3, 'Ask'] }), ['Intro', 'Ask']);
    assert.equal(outlineFrom(null), null);
    assert.equal(outlineFrom({ features: [] }), null);
    assert.equal(outlineFrom({ features: Array(20).fill('x') }).length, 12);
});

test('deckFromBundle reads deck.json, or says why not', () => {
    assert.equal(deckFromBundle(bundleOf({ [DECK_FILE]: JSON.stringify(deck), 'index.html': 'x' })).deck.slides.length, 10);
    assert.equal(deckFromBundle(bundleOf({ 'index.html': 'x' })).code, 'not_a_deck');
    assert.equal(deckFromBundle(bundleOf({ [DECK_FILE]: '{bad' })).code, 'not_a_deck');
    assert.equal(deckFromBundle(bundleOf({ [DECK_FILE]: '{"slides":[]}' })).code, 'not_a_deck');
    assert.equal(deckFromBundle('bm90IGEgemlw').code, 'unreadable_bundle');
});

test('deckToPptx makes a 16:9 PowerPoint with one slide per deck slide, notes and native charts', async () => {
    const d = normalizeDeck(deck);
    const bytes = await deckToPptx(d);
    assert.ok(Buffer.isBuffer(bytes) && bytes.length > 10000);
    const files = readZip(bytes, { limits: STORED_LIMITS, onUnsafePath: 'skip' }).files;
    const names = files.map((f) => f.path);
    assert.equal(names.filter((n) => /^ppt\/slides\/slide\d+\.xml$/.test(n)).length, 10);
    assert.equal(names.filter((n) => /^ppt\/charts\/chart\d+\.xml$/.test(n)).length, 3);
    assert.ok(names.some((n) => /^ppt\/notesSlides\/notesSlide\d+\.xml$/.test(n)));
    const pres = files.find((f) => f.path === 'ppt/presentation.xml').data.toString();
    assert.match(pres, /<p:sldSz cx="9144000" cy="5143500"/);
    const all = files.filter((f) => /^ppt\/slides\/slide\d+\.xml$/.test(f.path)).map((f) => f.data.toString()).join('');
    assert.ok(all.includes('Bean There') && all.includes('Thanks &lt;&amp;&gt;'));
    assert.ok(all.includes('FF8800'), 'accent colour used');
    const notes = files.filter((f) => /notesSlide\d+\.xml$/.test(f.path)).map((f) => f.data.toString()).join('');
    assert.ok(notes.includes('Say hello.'));
});

test('pptxName makes a safe file name', () => {
    assert.equal(pptxName('My "Deck" / 2027!'), 'my-deck-2027');
    assert.equal(pptxName(''), 'slides');
    assert.equal(pptxName('日本語'), 'slides');
});
