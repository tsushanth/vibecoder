import test from 'node:test';
import assert from 'node:assert/strict';
import { deriveTitle } from '../../lib/projectTitle.js';

test('"an" is removed as a whole word (it used to leave a stray "N")', () => {
    assert.equal(deriveTitle('Build an expense tracker'), 'Expense Tracker');
    assert.equal(deriveTitle('Make an inventory app for my shop'), 'Inventory App');
    assert.equal(deriveTitle('build me an app for dogs'), 'App');
    assert.equal(deriveTitle('Create an app in which we add people'), 'App');
});

test('a, the and me a keep working', () => {
    assert.equal(deriveTitle('Build a todo app'), 'Todo App');
    assert.equal(deriveTitle('Design the checkout page'), 'Checkout Page');
    assert.equal(deriveTitle('make me a budget planner'), 'Budget Planner');
});

test('a word that only starts with an article is not eaten', () => {
    assert.equal(deriveTitle('Build anagram solver'), 'Anagram Solver');
    assert.equal(deriveTitle('Create theatre booking'), 'Theatre Booking');
});

test('a title never ends on a dangling word', () => {
    assert.equal(deriveTitle('I need to link a site i built with loveable'), 'I Need To Link');
    assert.equal(deriveTitle('recipe app in'), 'Recipe App');
});

test('cuts at the usual connectors and at five words', () => {
    assert.equal(deriveTitle('Build a habit tracker with streaks and charts'), 'Habit Tracker');
    assert.equal(deriveTitle('weekly meal planner for busy parents who cook'), 'Weekly Meal Planner');
    assert.equal(deriveTitle('one two three four five six seven'), 'One Two Three Four Five');
});

test('empty, blank and non-string input fall back to My App', () => {
    assert.equal(deriveTitle(''), 'My App');
    assert.equal(deriveTitle('   '), 'My App');
    assert.equal(deriveTitle(undefined), 'My App');
    assert.equal(deriveTitle(null), 'My App');
});

test('title is at most 50 characters', () => {
    assert.ok(deriveTitle('Supercalifragilisticexpialidocious '.repeat(3)).length <= 50);
});

// ---- non-English prompts and titles taken from the generated page (multilingual pilot 2026-11-28)
import { titleFromHtml, titleFromBundle, cutAtWord, graphemes } from '../../lib/projectTitle.js';

test('Turkish: dotted and dotless i are cased with Turkish rules and nothing is left combining', () => {
    assert.equal(deriveTitle('İSTANBUL İÇİN gezi planlayıcı uygulaması yap'), 'İstanbul İçin Gezi Planlayıcı Uygulaması');
    assert.equal(deriveTitle('ISPARTA gezi rehberi uygulaması yap'), 'Isparta Gezi Rehberi Uygulaması Yap');
    assert.equal(deriveTitle('Küçük giyim mağazam için bir online alışveriş uygulaması yap'), 'Küçük Giyim Mağazam');
    assert.ok(!/̇/.test(deriveTitle('İSTANBUL İÇİN gezi')), 'no stray combining dot above');
});

test('a title never ends on a dangling word in the common languages of the pilot', () => {
    assert.equal(deriveTitle('Küçük giyim mağazam için bir'), 'Küçük Giyim Mağazam');
    assert.equal(deriveTitle('Crea una app de'), 'Crea Una App');
    assert.equal(deriveTitle('Buat aplikasi kuis untuk'), 'Buat Aplikasi Kuis');
    assert.equal(deriveTitle('Crie um app de loja para a'), 'Crie Um App De Loja');
});

test('apostrophes are kept (they used to be deleted: "Lép")', () => {
    assert.equal(deriveTitle("Crée une application pour l'épicerie"), "Crée Une Application Pour L'épicerie");
});

test('only the first clause is the title, in any script', () => {
    assert.equal(deriveTitle('Aplicación de tareas. Debe tener categorías y fechas.'), 'Aplicación De Tareas');
    const zh = deriveTitle('帮我做一个卖衣服的网店应用，可以加入购物车，显示总价，并通过微信发送订单');
    assert.ok(zh.length > 0 && graphemes(zh).length <= 16, zh);
    assert.ok('帮我做一个卖衣服的网店应用'.startsWith(zh), zh);
});

test('Thai and Japanese (no spaces): cut at a word boundary, short, never the whole sentence', () => {
    for (const p of ['สร้างแอปรายการงานประจำวันที่มีหมวดหมู่ วันครบกำหนด และแถบความคืบหน้า', 'お店の注文を管理するアプリを作って。カート機能と合計金額を表示したい']) {
        const t = deriveTitle(p);
        assert.ok(t.length > 0, p);
        assert.ok(graphemes(t).length <= 16, `${t} is ${graphemes(t).length}`);
        assert.ok(p.replace(/\s/g, '').startsWith(t.replace(/\s/g, '')), `${t} must be a prefix of the prompt`);
    }
});

test('Hindi and Arabic titles are the start of the sentence without breaking a grapheme', () => {
    const hi = deriveTitle('मेरी छोटी कपड़ों की दुकान के लिए एक ऑनलाइन शॉप ऐप बनाओ।');
    assert.ok(hi.startsWith('मेरी छोटी कपड़ों'), hi);
    assert.ok(graphemes(hi).length <= 40);
    const ar = deriveTitle('اصنع تطبيق متجر إلكتروني لمحلي الصغير لبيع الملابس. يجب أن يعرض المنتجات');
    assert.ok(ar.startsWith('اصنع تطبيق'), ar);
    assert.ok(!ar.includes('.'));
});

test('cutAtWord never splits a grapheme, a surrogate pair or a word that fits', () => {
    assert.equal(cutAtWord('one two three', 7), 'one two');
    assert.equal(cutAtWord('abcdefghij', 4), 'abcd');
    const flag = '🇹🇷🇹🇷🇹🇷';
    assert.equal(graphemes(cutAtWord(flag, 2)).length, 2);
    assert.equal(cutAtWord('कपड़ों की दुकान', 9).includes('�'), false);
    assert.equal(cutAtWord('', 5), '');
});

test('titleFromHtml reads the page title, decodes entities, rejects generic ones', () => {
    assert.equal(titleFromHtml('<html><head><title> متجر الملابس </title></head>'), 'متجر الملابس');
    assert.equal(titleFromHtml('<title>Tom &amp; Jerry&#39;s &quot;Shop&quot;</title>'), 'Tom & Jerry\'s "Shop"');
    assert.equal(titleFromHtml('<title>कक्षा 10 विज्ञान क्विज़</title>'), 'कक्षा 10 विज्ञान क्विज़');
    for (const g of ['Document', 'index', 'Untitled', 'My App', 'App', 'Web App', '', '   ', 'title', 'undefined', 'Page']) assert.equal(titleFromHtml(`<title>${g}</title>`), null, g);
    assert.equal(titleFromHtml('<p>no title</p>'), null);
    assert.equal(titleFromHtml(null), null);
});

test('titleFromHtml cuts a long page title at a word boundary and strips control and bidi-override characters', () => {
    const long = `<title>${'Gunluk is planlayici uygulamasi '.repeat(5)}</title>`;
    const t = titleFromHtml(long);
    assert.ok(graphemes(t).length <= 40);
    assert.ok(!t.endsWith(' '));
    assert.equal(titleFromHtml('<title>Ho‮la\u0000‏</title>'), 'Hola');
});

test('titleFromBundle reads index.html from a zip bundle', async () => {
    const zlib = await import('node:zlib');
    const name = Buffer.from('index.html');
    const html = Buffer.from('<html><title>Daftar Tugas Harian</title></html>');
    const comp = zlib.deflateRawSync(html);
    const lh = Buffer.alloc(30); lh.writeUInt32LE(0x04034b50, 0); lh.writeUInt16LE(8, 8); lh.writeUInt32LE(comp.length, 18); lh.writeUInt32LE(html.length, 22); lh.writeUInt16LE(name.length, 26);
    const local = Buffer.concat([lh, name, comp]);
    const ch = Buffer.alloc(46); ch.writeUInt32LE(0x02014b50, 0); ch.writeUInt16LE(8, 10); ch.writeUInt32LE(comp.length, 20); ch.writeUInt32LE(html.length, 24); ch.writeUInt16LE(name.length, 28); ch.writeUInt32LE(0, 42);
    const central = Buffer.concat([ch, name]);
    const eocd = Buffer.alloc(22); eocd.writeUInt32LE(0x06054b50, 0); eocd.writeUInt16LE(1, 8); eocd.writeUInt16LE(1, 10); eocd.writeUInt32LE(central.length, 12); eocd.writeUInt32LE(local.length, 16);
    const zip = Buffer.concat([local, central, eocd]).toString('base64');
    assert.equal(titleFromBundle(zip), 'Daftar Tugas Harian');
    assert.equal(titleFromBundle('not a zip'), null);
    assert.equal(titleFromBundle(undefined), null);
});

import { readyTitlePatch } from '../../lib/projectTitle.js';

test('readyTitlePatch renames only a title that still is the one derived from the prompt', () => {
    const bundleTitle = '<html><title>Loja de Roupas</title></html>';
    const prompt = 'Crie um app de loja para minha loja de roupas';
    assert.deepEqual(readyTitlePatch({ html: bundleTitle, currentTitle: deriveTitle(prompt), prompt }), { title: 'Loja de Roupas' });
    // a title the creator typed is theirs
    assert.deepEqual(readyTitlePatch({ html: bundleTitle, currentTitle: 'My bakery', prompt }), {});
    // nothing usable in the page: keep what is there
    assert.deepEqual(readyTitlePatch({ html: '<title>Document</title>', currentTitle: deriveTitle(prompt), prompt }), {});
    // blank or placeholder current titles are replaced
    assert.deepEqual(readyTitlePatch({ html: bundleTitle, currentTitle: '', prompt }), { title: 'Loja de Roupas' });
    assert.deepEqual(readyTitlePatch({ html: bundleTitle, currentTitle: 'My App', prompt }), { title: 'Loja de Roupas' });
    // the same title: no write
    assert.deepEqual(readyTitlePatch({ html: '<title>Crie Um App De Loja</title>', currentTitle: deriveTitle(prompt), prompt }), {});
});

// ---- review of PR 172, item 2: acronyms stay as typed, English titles do not change ----
// The function as it was before this PR (origin/main), kept here as the reference for the golden test.
const LEGACY_DANGLING = new Set(['a', 'an', 'the', 'in', 'to', 'of', 'for', 'with', 'and', 'or', 'on', 'at', 'by', 'as', 'my', 'your', 'is', 'are', 'that', 'which', 'where']);
function deriveTitleBeforePr172(prompt) {
    const words = String(prompt ?? '').trim()
        .replace(/^(?:build|create|make|design|develop)\s+(?:(?:me\s+)?(?:an?|the)\s+)?/i, '')
        .replace(/\s+(?:with|that|where|which|for|using|featuring|including|and\s+a)\s+.*/i, '')
        .split(/\s+/)
        .slice(0, 5);
    while (words.length > 1 && LEGACY_DANGLING.has(words[words.length - 1].toLowerCase())) words.pop();
    const title = words.join(' ').substring(0, 50) || 'My App';
    return title.split(' ').map((w) => w.charAt(0).toUpperCase() + w.slice(1)).join(' ');
}

const ENGLISH_PROMPTS = [
    'Build a PDF merger', 'QR code generator', 'AI chatbot for CRM', 'BMI calculator', 'Q&A app', 'Make a URL shortener with analytics',
    'Create an API tester', 'Build a todo app', 'Build an expense tracker', 'Make an inventory app for my shop', 'weekly meal planner for busy parents who cook',
    'Design the checkout page', 'make me a budget planner', 'Build a habit tracker with streaks and charts', 'I need to link a site i built with loveable',
    'recipe app in', 'one two three four five six seven', 'GPS route logger for runners', 'NFC business card scanner', 'USB device inventory',
    'SMS reminder app for appointments', 'ADHD focus timer', 'CV builder with templates', 'PC build planner', 'TV show tracker', 'UI kit viewer',
    'UX research notes app', 'ID photo maker', 'Todo app. It should have categories and due dates.', 'Create a things to do list', 'Todo list, with dark mode',
    'Build anagram solver', 'Create theatre booking', "Build a dog walker's schedule", 'build a CRM for dentists', 'Random Name Picker', 'workout log (simple)',
    'a quiz game about space', '   spaced   out   prompt here please now  ', 'Develop a NASA picture of the day viewer', 'Make a 3D printing cost calculator', '',
];

test('golden: ordinary English prompts give exactly the title they gave before the PR', () => {
    assert.ok(ENGLISH_PROMPTS.length >= 25);
    for (const p of ENGLISH_PROMPTS) assert.equal(deriveTitle(p), deriveTitleBeforePr172(p), JSON.stringify(p));
});

test('acronyms are not turned into title case', () => {
    const cases = {
        'Build a PDF merger': 'PDF Merger', 'QR code generator': 'QR Code Generator', 'AI chatbot for CRM': 'AI Chatbot', 'BMI calculator': 'BMI Calculator',
        'Q&A app': 'Q&A App', 'URL shortener': 'URL Shortener', 'SMS reminders': 'SMS Reminders', 'GPS tracker': 'GPS Tracker', 'USB manager': 'USB Manager',
        'NFC reader': 'NFC Reader', 'CV maker': 'CV Maker', 'PC builder': 'PC Builder', 'TV guide': 'TV Guide', 'ADHD planner': 'ADHD Planner',
    };
    for (const [p, t] of Object.entries(cases)) assert.equal(deriveTitle(p), t, p);
});

test('product spellings typed with a lowercase first letter are kept', () => {
    assert.equal(deriveTitle('iOS style settings page'), 'iOS Style Settings Page');
    assert.equal(deriveTitle('Build an iPhone battery log'), 'iPhone Battery Log');
});

test('other languages keep acronyms too; Turkish casing lowers only long all-caps words and words with İ', () => {
    assert.equal(deriveTitle('PDF dönüştürücü uygulaması yap'), 'PDF Dönüştürücü Uygulaması Yap');
    assert.equal(deriveTitle('QR kod oluşturucu için bir uygulama'), 'QR Kod Oluşturucu');
    assert.equal(deriveTitle('İZMİR gezi rehberi uygulaması'), 'İzmir Gezi Rehberi Uygulaması');
    assert.equal(deriveTitle('Crea una app de PDF y QR'), 'Crea Una App De PDF');
    assert.equal(deriveTitle('Crie um gerador de QR code para lojas'), 'Crie Um Gerador De QR');
});

test('English words that look like another language dangling word are not trimmed (things to do)', () => {
    assert.equal(deriveTitle('Create a things to do list'), 'Things To Do List');
    assert.equal(deriveTitle('Plan things to do'), 'Plan Things To Do');
});
