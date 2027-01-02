import test from 'node:test';
import assert from 'node:assert/strict';
import { appLabel, androidXmlText, packageIdFor, applyAppName } from '../../lib/appname.js';
import { cutAtWord } from '../../../backend/lib/projectTitle.js';

const g = (s) => [...new Intl.Segmenter(undefined, { granularity: 'grapheme' }).segment(s)].length;

test('a title from the page is the label as it is (no English verb stripping, no re-casing)', () => {
    for (const t of ['متجر الملابس', 'Daftar Tugas Harian', 'कक्षा 10 विज्ञान क्विज़', 'İstanbul Rehberi', "L'épicerie", 'Tienda de ropa']) assert.equal(appLabel(t), t);
});

test('the old English-only heuristics are gone: "Create..." in a title stays', () => {
    assert.equal(appLabel('Create Your Day'), 'Create Your Day');
});

test('30 graphemes at most, cut at a word boundary, never inside a grapheme or a word that fits', () => {
    const l = appLabel('Günlük işlerimi düzenlemek için yapılacaklar listesi');
    assert.ok(g(l) <= 30, l);
    assert.equal(l, 'Günlük işlerimi düzenlemek');
    assert.ok(!l.endsWith(' '));
    assert.equal(appLabel('🇹🇷'.repeat(40)).length > 0, true);
    assert.ok(g(appLabel('🇹🇷'.repeat(40))) <= 30);
    assert.ok(g(appLabel('कपड़ों '.repeat(20))) <= 30);
});

test('Thai, Chinese and Japanese labels are cut at a word boundary of the language', () => {
    for (const t of ['แอปรายการงานประจำวันที่มีหมวดหมู่วันครบกำหนดและแถบความคืบหน้า', '帮我做一个卖衣服的网店应用可以加入购物车显示总价并通过微信发送订单', 'お店の注文を管理するアプリを作ってカート機能と合計金額を表示したい']) {
        const l = appLabel(t);
        assert.ok(l && g(l) <= 30, l);
        assert.ok(t.startsWith(l), l);
    }
});

test('blank or unusable input falls back to a neutral name', () => {
    for (const x of ['', '   ', null, undefined, '\u202E\u0000']) assert.equal(appLabel(x), 'My App');
});

test('control characters and bidi overrides are removed, ZWNJ (Persian) is kept', () => {
    assert.equal(appLabel('Ho\u202Ela\u0000'), 'Hola');
    assert.equal(appLabel('می\u200Cخواهم'), 'می\u200Cخواهم');
});

test('strings.xml text: quotes, apostrophes, ampersand, angle brackets, @ ? % and backslash cannot break the resource file', () => {
    assert.equal(androidXmlText("L'épicerie"), "L\\'épicerie");
    assert.equal(androidXmlText('Tom & Jerry <b>'), 'Tom &amp; Jerry &lt;b&gt;');
    assert.equal(androidXmlText('"Shop"'), '\\"Shop\\"');
    assert.equal(androidXmlText('@home'), '\\@home');
    assert.equal(androidXmlText('?help'), '\\?help');
    assert.equal(androidXmlText('50% off'), '50 off');
    assert.equal(androidXmlText('a\\b'), 'ab');
});

test('applyAppName puts the label in strings.xml even when it contains $ replacement patterns', () => {
    const xml = '<resources><string name="app_name">VibeBuild App</string><string name="x">VibeBuild App</string></resources>';
    const out = applyAppName(xml, "Pay $& Go $1 '$'");
    assert.match(out, /<string name="app_name">Pay \$&amp; Go \$1 \\'\$\\'<\/string>/);
    assert.match(out, /<string name="x">VibeBuild App<\/string>/);
});

// The first 20 characters are kept exactly as before: changing them would make an updated APK a different app for people who installed it.
test('package id: ASCII only, lowercase, starts with a letter, derived from the project id, unique per project', () => {
    const a = packageIdFor('0b2c6f9e-1111-4222-8333-444455556666');
    const b = packageIdFor('0b2c6f9e-1111-4222-9333-444455556666');
    assert.match(a, /^com\.vibebuild\.app\.a[a-z0-9]{20}$/);
    assert.notEqual(a, b);
    assert.equal(packageIdFor('0b2c6f9e-1111-4222-8333-444455556666'), a);
});

test('package id: short ASCII ids keep the value they always had; ids with no ASCII letter or digit get their own random package', () => {
    assert.equal(packageIdFor('proj1'), 'com.vibebuild.app.aproj1');
    const ids = new Set();
    for (const x of [undefined, null, '', 'مشروع', '१२३४५', '...', '---']) {
        const p = packageIdFor(x);
        assert.match(p, /^com\.vibebuild\.app\.a[a-z0-9]{20}$/, String(x));
        ids.add(p);
    }
    assert.equal(ids.size, 7, 'each unusable id gets its own package');
});

test('the worker and backend cut a title the same way', () => {
    for (const t of ['Günlük işlerimi düzenlemek için yapılacaklar listesi', 'कक्षा 10 विज्ञान क्विज़ और परीक्षा की तैयारी करो', '帮我做一个卖衣服的网店应用可以加入购物车']) assert.equal(appLabel(t), cutAtWord(t, 30));
});
