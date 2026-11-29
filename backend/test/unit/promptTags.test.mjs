import test from 'node:test';
import assert from 'node:assert/strict';
import { PROMPT_LANGS, PROMPT_SOURCES, CHIP_IDS, languageFirstOn, detectPromptLang, classifyPromptSource, tagsForNewBuild, chipTapEvent } from '../../lib/promptTags.js';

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

test('chipTapEvent: flag off or unknown chip -> nothing; otherwise the closed-list row', () => {
    assert.equal(chipTapEvent({ env: {}, body: { chipId: 'ar_booking', lang: 'ar' }, source: 'web' }), null);
    const on = { LANGUAGE_FIRST_ENABLED: 'true' };
    assert.equal(chipTapEvent({ env: on, body: { chipId: 'made_up' }, source: 'web' }), null);
    assert.equal(chipTapEvent({ env: on, body: { chipId: 'Lista de pedidos' }, source: 'web' }), null);
    assert.equal(chipTapEvent({ env: on, body: null, source: 'web' }), null);
    assert.deepEqual(chipTapEvent({ env: on, body: { chipId: 'ar_booking', lang: 'ar' }, source: 'web' }), { event: 'chip_tapped', props: { chip_id: 'ar_booking', lang: 'ar', source: 'web' } });
});

test('vocabularies: no duplicates, ids are lower-case words, sources as specified', () => {
    assert.deepEqual([...PROMPT_SOURCES], ['chip', 'typed', 'edited-chip']);
    for (const list of [PROMPT_SOURCES, CHIP_IDS, PROMPT_LANGS]) assert.equal(new Set(list).size, list.length);
    for (const id of CHIP_IDS) assert.match(id, /^[a-z0-9]+(_[a-z]+)?$/);
});
