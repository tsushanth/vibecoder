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

test('a title cut at its length limit never ends in half of an emoji (the database refuses such a row)', () => {
    for (let pad = 45; pad < 52; pad++) assert.ok(deriveTitle(`${'字'.repeat(pad)}😀${'字'.repeat(20)}`).isWellFormed(), `emoji at ${pad}`);
});

// ---- non-English prompts (multilingual pilot 2026-11-28, PR #172 item 2)
import { cutAtWord, graphemes } from '../../lib/projectTitle.js';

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

// ---- review of PR 172, item 2: acronyms stay as typed, English titles do not change ----
// The function as it was before this change (origin/main 45c7c4f2), kept here as the reference for the golden test.
const LEGACY_DANGLING = new Set(['a', 'an', 'the', 'in', 'to', 'of', 'for', 'with', 'and', 'or', 'on', 'at', 'by', 'as', 'my', 'your', 'is', 'are', 'that', 'which', 'where']);
function deriveTitleBeforePr172(prompt) {
    const words = String(prompt ?? '').trim()
        .replace(/^(?:build|create|make|design|develop)\s+(?:(?:me\s+)?(?:an?|the)\s+)?/i, '')
        .replace(/\s+(?:with|that|where|which|for|using|featuring|including|and\s+a)\s+.*/i, '')
        .split(/\s+/)
        .slice(0, 5);
    while (words.length > 1 && LEGACY_DANGLING.has(words[words.length - 1].toLowerCase())) words.pop();
    const title = words.join(' ').slice(0, 50).replace(/[\uD800-\uDBFF]$/, '') || 'My App'; // cutText(…, 50)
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
