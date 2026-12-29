import { test } from 'node:test';
import assert from 'node:assert/strict';
import { normalizeDeck, parseDeckReply, renderDeckHtml, deckFiles, deckFromFiles, chartSvg, THEMES, DECK_FILE } from '../lib/slides/deck.js';
import { buildDeck, newDeckMessage, editDeckMessage, DECK_SYSTEM } from '../lib/slides/build.js';
import { registerSlidesRoutes, slidesEnabled } from '../lib/slides/routes.js';

const good = {
    title: 'Coffee shop plan', lang: 'en', theme: 'paper', accent: '#AA3300',
    slides: [
        { layout: 'title', title: 'Bean There', subtitle: 'A neighbourhood coffee shop', notes: 'Hello.' },
        { layout: 'bullets', title: 'Why now', bullets: ['Foot traffic is up', 'No cafe within 1 km'] },
        { layout: 'two_column', title: 'Plan', left: { heading: 'Year 1', bullets: ['Open'] }, right: { heading: 'Year 2', bullets: ['Second site'] } },
        { layout: 'chart', title: 'Sales', chart: { type: 'bar', labels: ['Q1', 'Q2', 'Q3'], values: [10, 20, 15], unit: 'k' } },
        { layout: 'stat', title: 'Margin', stat: '62%', label: 'gross margin on drinks' },
        { layout: 'quote', quote: 'Best flat white in town', by: 'A regular' },
        { layout: 'closing', title: 'Thank you' },
    ],
};

test('normalizeDeck keeps a good deck and fills defaults', () => {
    const d = normalizeDeck(good);
    assert.equal(d.slides.length, 7);
    assert.equal(d.theme, 'paper');
    assert.equal(d.accent, '#aa3300');
    assert.equal(d.version, 1);
    assert.equal(d.lang, 'en');
});

test('normalizeDeck drops unusable slides and rejects a deck with fewer than 3', () => {
    assert.equal(normalizeDeck(null), null);
    assert.equal(normalizeDeck({ slides: 'x' }), null);
    assert.equal(normalizeDeck({ slides: [{ layout: 'bullets', title: 'a', bullets: [] }, { layout: 'title', title: 'b' }, { layout: 'closing', title: 'c' }] }), null);
    const d = normalizeDeck({ theme: 'nope', accent: 'red', slides: [...good.slides, { layout: 'chart', title: 'bad', chart: { labels: ['a'], values: [1] } }, { layout: 'pie?', title: 'x', bullets: ['y'] }] });
    assert.equal(d.theme, 'midnight');
    assert.equal(d.accent, undefined);
    assert.equal(d.slides.length, 8); // bad chart dropped, unknown layout becomes bullets
    assert.equal(d.slides[7].layout, 'bullets');
});

test('normalizeDeck caps sizes and counts', () => {
    const many = { slides: Array.from({ length: 40 }, (_, i) => ({ layout: 'bullets', title: 'T'.repeat(500) + i, bullets: Array(20).fill('b'.repeat(400)) })) };
    const d = normalizeDeck(many);
    assert.equal(d.slides.length, 20);
    assert.ok(d.slides[0].title.length <= 90);
    assert.equal(d.slides[0].bullets.length, 6);
    assert.ok(d.slides[0].bullets[0].length <= 140);
});

test('pie charts refuse negative values; values must be finite numbers', () => {
    const base = (chart) => normalizeDeck({ slides: [{ layout: 'title', title: 'a' }, { layout: 'chart', title: 'c', chart }, { layout: 'closing', title: 'z' }, { layout: 'title', title: 'b' }] });
    assert.equal(base({ type: 'pie', labels: ['a', 'b'], values: [1, -1] }).slides.length, 3);
    assert.equal(base({ type: 'bar', labels: ['a', 'b'], values: [1, 'x'] }).slides.length, 3);
    assert.equal(base({ type: 'line', labels: ['a', 'b'], values: ['1', 2] }).slides.length, 4); // numeric strings are numbers
});

test('every text field is escaped in the page; nothing loads from another host', () => {
    const evil = normalizeDeck({ title: '</title><script>alert(1)</script>', lang: 'en"><x', slides: [
        { layout: 'title', title: '<img src=x onerror=alert(1)>', notes: '"><script>bad()</script>' },
        { layout: 'bullets', title: 'b', bullets: ['<b>bold</b>', "it's & ok"] },
        { layout: 'chart', title: 'c', chart: { type: 'pie', labels: ['<svg onload=1>', 'b'], values: [1, 2], unit: '<u>' } },
    ] });
    const html = renderDeckHtml(evil);
    assert.ok(!html.includes('<script>alert'));
    assert.ok(!html.includes('<img'));
    assert.ok(!html.includes('<svg onload'));
    assert.ok(!html.includes('<script>bad'));
    assert.ok(!html.includes('lang="en"><x'));
    assert.ok(html.includes('&lt;b&gt;bold&lt;/b&gt;'));
    assert.equal((html.match(/<script>/g) || []).length, 1, 'only the navigation script');
    assert.ok(!/(src|href)=["']?https?:/i.test(html), 'no outside resources');
});

test('the page has one fixed-size section per slide and print rules for PDF', () => {
    const d = normalizeDeck(good);
    const html = renderDeckHtml(d);
    assert.equal((html.match(/<section class="slide/g) || []).length, 7);
    assert.ok(html.includes('width:1280px;height:720px'));
    assert.ok(html.includes('@page{size:1280px 720px'));
    assert.ok(html.includes(THEMES.paper.bg));
    assert.ok(html.includes('#aa3300'));
});

test('chartSvg draws bars, lines and pies with escaped labels', () => {
    const c = { bg: '#000', fg: '#fff', muted: '#888', accent: '#0af', panel: '#111' };
    assert.equal((chartSvg({ type: 'bar', labels: ['a', 'b', 'c'], values: [1, -2, 3], unit: '' }, c).match(/<rect/g) || []).length, 3);
    assert.ok(chartSvg({ type: 'line', labels: ['a', 'b'], values: [1, 2], unit: '%' }, c).includes('<polyline'));
    assert.ok(chartSvg({ type: 'pie', labels: ['a', 'b'], values: [1, 0], unit: '' }, c).includes('<circle'));
    assert.ok(chartSvg({ type: 'pie', labels: ['x&y', 'b'], values: [1, 2], unit: '' }, c).includes('x&amp;y'));
});

test('deckFiles round-trips through deckFromFiles', () => {
    const files = deckFiles(normalizeDeck(good));
    assert.deepEqual(Object.keys(files).sort(), [DECK_FILE, 'index.html'].sort());
    assert.deepEqual(deckFromFiles(files), normalizeDeck(good));
    assert.equal(deckFromFiles({ 'index.html': 'x' }), null);
    assert.equal(deckFromFiles({ [DECK_FILE]: '{not json' }), null);
});

test('parseDeckReply reads an object inside a fence or a sentence', () => {
    assert.deepEqual(parseDeckReply('```json\n{"a":1}\n```'), { a: 1 });
    assert.deepEqual(parseDeckReply('Here: {"a":{"b":2}} done'), { a: { b: 2 } });
    assert.equal(parseDeckReply('no object'), null);
    assert.equal(parseDeckReply('{bad'), null);
});

test('messages carry the outline, the source and the current deck', () => {
    const m = newDeckMessage({ prompt: 'pitch', outline: ['Intro', 'Ask'], source: 'Revenue was 5' });
    assert.ok(m.includes('1. Intro') && m.includes('2. Ask') && m.includes('Revenue was 5'));
    assert.ok(newDeckMessage({ prompt: 'x'.repeat(9000) }).length < 4100);
    const e = editDeckMessage({ deck: normalizeDeck(good), change: 'make slide 2 shorter' });
    assert.ok(e.includes('Bean There') && e.includes('make slide 2 shorter'));
    assert.ok(DECK_SYSTEM.includes('Never invent statistics'));
});

function fakeLlm(replies, open = new Set()) {
    const calls = [];
    return {
        calls,
        isOpen: (m) => open.has(m),
        chat: async (args) => {
            calls.push(args);
            const r = replies.shift();
            if (r instanceof Error) throw r;
            return { text: r, costUsd: 0.001 };
        },
    };
}

test('buildDeck returns files on a good reply and asks once more on a bad one', async () => {
    const llm = fakeLlm(['not json', JSON.stringify(good)]);
    const r = await buildDeck({ llm, models: ['m1', 'm2'], message: 'x' });
    assert.equal(r.ok, true);
    assert.equal(r.model, 'm1');
    assert.equal(r.attempts, 2);
    assert.equal(llm.calls[1].messages.length, 4); // the bad reply and the correction went back to the same model
    assert.ok(r.files['index.html'].includes('Bean There'));
    assert.ok(Math.abs(r.costUsd - 0.002) < 1e-9);
    assert.deepEqual(llm.calls[0].extra, { response_format: { type: 'json_object' } });
});

test('buildDeck moves to the next model on a provider error and skips open breakers', async () => {
    const err = Object.assign(new Error('HTTP 500'), { costUsd: 0 });
    const llm = fakeLlm([err, JSON.stringify(good)], new Set(['m0']));
    const r = await buildDeck({ llm, models: ['m0', 'm1', 'm2'], message: 'x' });
    assert.equal(r.ok, true);
    assert.equal(r.model, 'm2');
    assert.equal(llm.calls[0].model, 'm1');
});

test('buildDeck reports invalid_deck after two unusable replies on every model', async () => {
    const llm = fakeLlm(['{"slides":[]}', '{"slides":[]}', '{}', '{}']);
    const r = await buildDeck({ llm, models: ['m1', 'm2'], message: 'x' });
    assert.deepEqual([r.ok, r.cause, r.attempts], [false, 'invalid_deck', 4]);
    assert.equal((await buildDeck({ llm: null, models: ['m'], message: 'x' })).cause, 'no_llm');
});

test('buildDeck stops at the deadline', async () => {
    let t = 0;
    const llm = fakeLlm([]);
    const r = await buildDeck({ llm, models: ['m1'], message: 'x', deadlineMs: 1000, now: () => (t += 2000) });
    assert.equal(r.cause, 'timeout');
    assert.equal(llm.calls.length, 0);
});

function fakeApp() {
    const routes = {};
    return { routes, post: (p, _auth, h) => { routes[p] = h; } };
}
function fakeRes() {
    const r = { statusCode: 200, headers: {}, body: null };
    r.status = (c) => { r.statusCode = c; return r; };
    r.json = (b) => { r.body = b; return r; };
    r.set = (k, v) => { r.headers[k] = v; return r; };
    r.end = (b) => { r.body = b; return r; };
    return r;
}

test('/slides/pdf is 404 while the switch is off, 400 for a bad deck, a PDF otherwise, and always gives the slot back', async () => {
    assert.equal(slidesEnabled({}), false);
    assert.equal(slidesEnabled({ SLIDES_MODE_ENABLED: 'true' }), true);
    let on = false, held = 0;
    const app = fakeApp();
    registerSlidesRoutes(app, { authMiddleware: null, enabled: () => on, slot: { acquire: () => { held += 1; return () => { held -= 1; }; } }, pdf: async (d) => Buffer.from(`%PDF ${d.slides.length}`) });
    const h = app.routes['/slides/pdf'];
    let res = fakeRes(); await h({ body: { deck: good } }, res); assert.equal(res.statusCode, 404);
    on = true;
    res = fakeRes(); await h({ body: { deck: { slides: [] } } }, res); assert.equal(res.statusCode, 400);
    res = fakeRes(); await h({ body: { deck: good } }, res);
    assert.equal(res.headers['Content-Type'], 'application/pdf');
    assert.equal(res.body.toString(), '%PDF 7');
    assert.equal(held, 0);
    const app2 = fakeApp();
    registerSlidesRoutes(app2, { authMiddleware: null, enabled: () => true, slot: { acquire: () => null }, pdf: async () => Buffer.alloc(1) });
    res = fakeRes(); await app2.routes['/slides/pdf']({ body: { deck: good } }, res); assert.equal(res.statusCode, 429);
    const app3 = fakeApp();
    registerSlidesRoutes(app3, { authMiddleware: null, enabled: () => true, slot: { acquire: () => { held += 1; return () => { held -= 1; }; } }, pdf: async () => { throw new Error('chrome gone'); } });
    res = fakeRes(); await app3.routes['/slides/pdf']({ body: { deck: good } }, res);
    assert.equal(res.statusCode, 503);
    assert.equal(held, 0);
});

test('withUnit puts currency first, a space before a word, and nothing before a symbol', async () => {
    const { withUnit } = await import('../lib/slides/deck.js');
    assert.equal(withUnit(8000, '$'), '$8,000');
    assert.equal(withUnit(62, '%'), '62%');
    assert.equal(withUnit(12, 'k'), '12k');
    assert.equal(withUnit(8000, 'dollars'), '8,000 dollars');
    assert.equal(withUnit(3, ''), '3');
    assert.equal(withUnit(3, '<b>'), '3&lt;b&gt;');
});
