import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { PROMPT_LANGS, PROMPT_SOURCES, CHIP_IDS, languageFirstOn, detectPromptLang, classifyPromptSource, tagsForNewBuild, chipEvent } from '../../lib/promptTags.js';

test('flag: exactly "true" turns it on', () => {
    assert.equal(languageFirstOn({ LANGUAGE_FIRST_ENABLED: 'true' }), true);
    for (const v of [undefined, '', 'false', '1', 'TRUE', 'True', ' true', 'true ', 'on', 'yes']) assert.equal(languageFirstOn({ LANGUAGE_FIRST_ENABLED: v }), false, String(v));
    assert.equal(languageFirstOn(null), false);
    assert.equal(languageFirstOn({}), false);
});

test('detectPromptLang: the cohort script and stopword rules', () => {
    const cases = [
        ['Build a todo app with a list and a timer', 'en'],
        ['Quiero crear una app para mi negocio de comida', 'es'],
        ['Faça um aplicativo para a minha loja de roupas', 'pt'],
        ['Buatkan aplikasi kasir untuk toko saya', 'id'],
        ['Bana bir uygulama yap, randevu için', 'tr'],
        ['tôi muốn một ứng dụng bán hàng', 'vi'],
        ['mujhe ek dukan ka khata app banao', 'hi-Latn'],
        ['मुझे दुकान का उधार खाता ऐप चाहिए', 'hi'],
        ['أريد تطبيق لحجز المواعيد', 'ar'],
        ['برنامه‌ای برای رزرو میز چایخانه بساز', 'fa'],
        ['создай приложение для заметок', 'ru'],
        ['створи застосунок їжа', 'uk'],
        ['앱을 만들어줘', 'ko'],
        ['カレンダーアプリを作って', 'ja'],
        ['做一个记账应用', 'zh'],
        ['สร้างแอปจดบันทึก', 'th'],
        ['בנה לי אפליקציה', 'he'],
        ['Erstelle eine App mit der Liste', 'de'],
        ['Crée une application pour les clients', 'fr'],
    ];
    for (const [text, want] of cases) assert.equal(detectPromptLang(text), want, text);
    assert.equal(detectPromptLang('todo 123'), 'other');
    assert.equal(detectPromptLang('12345 !!!'), 'und');
    assert.equal(detectPromptLang(''), 'und');
    assert.equal(detectPromptLang(undefined), 'und');
    assert.equal(detectPromptLang(null), 'und');
    assert.equal(detectPromptLang({ toString() { throw new Error('x'); } }), 'und', 'never throws');
    assert.equal(detectPromptLang('a '.repeat(5000)), 'en', 'long input is cut, not slow');
});

test('detectPromptLang: every label it can return is on the closed list', () => {
    for (const text of ['hello world and the app', 'hola quiero una app', 'x', '😀', 'ああ', '가나', '中文', 'ابج', 'абв', 'कखग', 'กขค', 'אבג']) {
        assert.ok(PROMPT_LANGS.includes(detectPromptLang(text)), text);
    }
});

test('classifyPromptSource: a reported source is believed only for closed-list values', () => {
    assert.deepEqual(classifyPromptSource({ source: 'chip', chipId: 'es419_orders' }), { prompt_source: 'chip', chip_id: 'es419_orders' });
    assert.deepEqual(classifyPromptSource({ source: 'edited-chip', chipId: 'ar_booking' }), { prompt_source: 'edited-chip', chip_id: 'ar_booking' });
    assert.deepEqual(classifyPromptSource({ source: 'typed', chipId: 'es419_orders' }), { prompt_source: 'typed' }, 'typed carries no chip');
    assert.deepEqual(classifyPromptSource({ source: 'chip', chipId: 'made_up' }), { prompt_source: 'chip' });
    assert.deepEqual(classifyPromptSource({ source: 'chip', chipId: { x: 1 } }), { prompt_source: 'chip' });
    assert.deepEqual(classifyPromptSource({ source: 'pasted', chipId: 'es419_orders', prompt: 'x' }), {}, 'unknown source and no known chip stays unset');
    assert.deepEqual(classifyPromptSource({ source: ['chip'] }), {});
    assert.deepEqual(classifyPromptSource({}), {});
    assert.deepEqual(classifyPromptSource(), {});
});

test('classifyPromptSource: no report -> a prompt that is exactly a known suggestion is a chip, anything else is NOT called typed', () => {
    const known = (p) => p === 'Build a habit tracker';
    assert.deepEqual(classifyPromptSource({ prompt: 'Build a habit tracker', isKnownChip: known }), { prompt_source: 'chip', chip_id: 'suggested' });
    assert.deepEqual(classifyPromptSource({ prompt: 'my own idea', isKnownChip: known }), {});
    assert.deepEqual(classifyPromptSource({ prompt: 'x', isKnownChip: () => { throw new Error('boom'); } }), {}, 'a failing lookup never breaks a build');
});

test('tagsForNewBuild: null with the flag off; with it on, source + language and nothing from the text', () => {
    const body = { promptSource: 'chip', chipId: 'ptbr_orders' };
    assert.equal(tagsForNewBuild({ env: {}, body, prompt: 'Faça um aplicativo para os meus pedidos' }), null);
    assert.equal(tagsForNewBuild({ env: { LANGUAGE_FIRST_ENABLED: 'false' }, body, prompt: 'x' }), null);
    const on = { LANGUAGE_FIRST_ENABLED: 'true' };
    assert.deepEqual(tagsForNewBuild({ env: on, body, prompt: 'Faça um aplicativo para os meus pedidos' }), { prompt_source: 'chip', chip_id: 'ptbr_orders', prompt_lang: 'pt' });
    assert.deepEqual(tagsForNewBuild({ env: on, body: {}, prompt: 'Build me a thing for the app' }), { prompt_lang: 'en' });
    assert.deepEqual(tagsForNewBuild({ env: on, body: undefined, prompt: undefined }), { prompt_lang: 'und' });
});

test('chipEvent: a set shown is its own row, closed list only; a body with both a bad chip and a set is refused', () => {
    const on = { LANGUAGE_FIRST_ENABLED: 'true' };
    assert.deepEqual(chipEvent({ env: on, body: { shown: 'es419', lang: 'es' }, source: 'web' }), { event: 'chip_set_shown', props: { chip_set: 'es419', lang: 'es', source: 'web' } });
    assert.equal(chipEvent({ env: {}, body: { shown: 'es419' }, source: 'web' }), null);
    for (const shown of ['made_up', '__proto__', 'constructor', ['es419'], { a: 1 }, 5, null, 'x'.repeat(1e6), 'ES419']) assert.equal(chipEvent({ env: on, body: { shown }, source: 'web' }), null, String(shown).slice(0, 20));
    assert.equal(chipEvent({ env: on, body: { chipId: 'made_up', shown: 'es419' }, source: 'web' }), null);
    assert.equal(chipEvent({ env: on, body: { chipId: 'es419_orders', shown: 'es419' }, source: 'web' }).event, 'chip_tapped');
});

test('landingArm: only the two known arms are kept, and only with the flag on', () => {
    const on = { LANGUAGE_FIRST_ENABLED: 'true' };
    assert.equal(tagsForNewBuild({ env: on, body: { landingArm: 'chips' }, prompt: 'x' }).lf_arm, 'chips');
    assert.equal(tagsForNewBuild({ env: on, body: { landingArm: 'control' }, prompt: 'x' }).lf_arm, 'control');
    for (const a of ['Chips', 'treatment', '__proto__', ['chips'], { x: 1 }, 1, null]) assert.equal(tagsForNewBuild({ env: on, body: { landingArm: a }, prompt: 'x' }).lf_arm, undefined);
    assert.equal(tagsForNewBuild({ env: {}, body: { landingArm: 'chips' }, prompt: 'x' }), null);
});

test('chipEvent: flag off or unknown chip -> nothing; otherwise the closed-list row', () => {
    assert.equal(chipEvent({ env: {}, body: { chipId: 'ar_booking', lang: 'ar' }, source: 'web' }), null);
    const on = { LANGUAGE_FIRST_ENABLED: 'true' };
    assert.equal(chipEvent({ env: on, body: { chipId: 'made_up' }, source: 'web' }), null);
    assert.equal(chipEvent({ env: on, body: { chipId: 'Lista de pedidos' }, source: 'web' }), null);
    assert.equal(chipEvent({ env: on, body: null, source: 'web' }), null);
    assert.deepEqual(chipEvent({ env: on, body: { chipId: 'ar_booking', lang: 'ar' }, source: 'web' }), { event: 'chip_tapped', props: { chip_id: 'ar_booking', lang: 'ar', source: 'web' } });
});

test('vocabularies: no duplicates, ids are lower-case words, sources as specified', () => {
    assert.deepEqual([...PROMPT_SOURCES], ['chip', 'typed', 'edited-chip']);
    for (const list of [PROMPT_SOURCES, CHIP_IDS, PROMPT_LANGS]) assert.equal(new Set(list).size, list.length);
    for (const id of CHIP_IDS) assert.match(id, /^[a-z0-9]+(_[a-z]+)?$/);
});

// The web app's chip catalog is the source of the ids and the texts. Read it as text (it is TypeScript, not importable here).
const catalog = readFileSync(fileURLToPath(new URL('../../../web/src/lib/localeChips.ts', import.meta.url)), 'utf8');
const chips = [...catalog.matchAll(/\{ id: '([a-z0-9_]+)', label: '((?:[^'\\]|\\.)*)', prompt: '((?:[^'\\]|\\.)*)' \}/g)]
    .map((m) => ({ id: m[1], label: m[2], prompt: m[3].replace(/\\'/g, "'") }));

test('every chip id in the web catalog is accepted by the backend (else its events would be dropped)', () => {
    assert.ok(chips.length >= 28, `found ${chips.length} chips`);
    const ids = [...catalog.matchAll(/\{ id: '([a-z0-9]+_[a-z]+)'/g)].map((m) => m[1]);
    assert.equal(ids.length, chips.length, 'the parser saw every chip');
    for (const id of ids) assert.ok(CHIP_IDS.includes(id), id);
});

test('the language tag of each chip prompt is the language of its chip set (so prompt_lang is right for an untouched chip)', () => {
    const want = { en: 'en', es419: 'es', ptbr: 'pt', id: 'id', hinglish: 'hi-Latn', hi: 'hi', ar: 'ar', tr: 'tr', vi: 'vi' };
    for (const c of chips) assert.equal(detectPromptLang(c.prompt), want[c.id.split('_')[0]], `${c.id}: ${detectPromptLang(c.prompt)}`);
});
