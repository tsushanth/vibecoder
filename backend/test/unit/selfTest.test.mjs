import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { normalizeSelfTest, renderSelfTest, selfTestPayload, selfTestText, notesWithSelfTest, selfTestLanguage, SELF_TEST_LANGS, UNTESTED, selfTestOn } from '../../lib/selfTest.js';
import { storeBuildCheck } from '../../lib/buildCheck.js';

const REPORT = {
    v: 1, ran: true, kind: 'whatsapp', lang: 'en', repair: 'adopted',
    items: [
        { id: 'opens', status: 'passed', code: 'opens_ok' },
        { id: 'fits', status: 'repaired', code: 'fits_phone', was: 'too_wide' },
        { id: 'main', status: 'passed', code: 'whatsapp_link_ok', number: '34612345678' },
        { id: 'second', status: 'not_tested', code: 'cart_not_seen' },
    ],
    untested: ['whatsapp_delivery', 'payments'],
};

test('normalizeSelfTest keeps known codes and statuses only, in a fixed order', () => {
    const n = normalizeSelfTest({ ...REPORT, extra: 'x', items: [...REPORT.items.slice().reverse(), { id: 'main', status: 'passed', code: 'opens_ok' }, { id: 'x', status: 'passed', code: 'opens_ok' }, { id: 'opens', status: 'great', code: 'opens_ok' }], untested: ['payments', 'payments', '<b>', 'whatsapp_delivery'] });
    assert.deepEqual(n.items.map((i) => i.id), ['opens', 'fits', 'main', 'second']);
    assert.deepEqual(n.untested, ['payments', 'whatsapp_delivery']);
    assert.equal(n.extra, undefined);
    assert.equal(n.items[2].number, '34612345678');
    assert.equal(normalizeSelfTest({ ...REPORT, items: [{ id: 'main', status: 'passed', code: 'whatsapp_link_ok', number: '+34 <x>' }] }).items[0].number, undefined);
    for (const bad of [null, 'x', [], {}, { ran: 'yes' }, { ran: true, items: [] }]) assert.equal(normalizeSelfTest(bad), null, JSON.stringify(bad));
    assert.deepEqual(normalizeSelfTest({ ran: false, code: 'no_browser' }).items, []);
});

test('renderSelfTest: passed and repaired under tested, the rest under could not test, never "tested" for what did not run', () => {
    const r = renderSelfTest(normalizeSelfTest(REPORT), 'en');
    assert.deepEqual(r.tested.map((x) => x.status), ['passed', 'repaired', 'passed']);
    assert.equal(r.tested[1].text, 'Fixed automatically: It is wider than a phone screen, so people have to scroll sideways.');
    assert.match(r.tested[2].text, /WhatsApp message to \+34612345678/);
    assert.deepEqual(r.failed, []);
    assert.deepEqual(r.untested, ['Whether the order changes when an item is added.', 'Sending the message in WhatsApp itself.', 'Real payments.']);
    const notRun = renderSelfTest(normalizeSelfTest({ ran: false }), 'en');
    assert.deepEqual([notRun.tested, notRun.failed, notRun.untested], [[], [], ['The automatic test could not run this time, so nothing was tried.']]);
    const bad = renderSelfTest(normalizeSelfTest({ ran: true, items: [{ id: 'main', status: 'not_repaired', code: 'lost_after_reload' }, { id: 'second', status: 'failed', code: 'toggle_lost' }] }), 'en');
    assert.deepEqual(bad.failed.map((x) => x.text), ['An entry was added, but it was gone after reloading the page: saving may not work. An automatic fix was tried and did not work.', 'An entry marked done was no longer marked after reloading.']);
});

test('the language: the request\'s own, else the client\'s, else English; machine translations are marked', () => {
    const es = normalizeSelfTest({ ...REPORT, lang: 'es' });
    assert.equal(selfTestLanguage(es, { query: { lang: 'de' } }), 'es');
    const unknown = normalizeSelfTest({ ...REPORT, lang: undefined });
    assert.equal(selfTestLanguage(unknown, { query: { lang: 'de' } }), 'de');
    assert.equal(selfTestLanguage(unknown, { headers: { 'accept-language': 'pt-BR,pt;q=0.9' } }), 'pt');
    assert.equal(selfTestLanguage(unknown, {}), 'en');
    const p = selfTestPayload(es, {});
    assert.equal(p.lang, 'es');
    assert.equal(p.machine, true);
    assert.equal(selfTestPayload(normalizeSelfTest(REPORT), {}).machine, false);
    assert.ok(p.headings.tested && p.headings.untested);
});

test('the catalogue: every language the apps ship, every key, the placeholders kept', () => {
    const cat = JSON.parse(readFileSync(new URL('../../lib/selfTestStrings.json', import.meta.url), 'utf8'));
    const android = JSON.parse(readFileSync(new URL('../../lib/refusalStrings.json', import.meta.url), 'utf8')).langs;
    for (const lang of Object.keys(android)) assert.ok(SELF_TEST_LANGS.includes(lang), `missing ${lang}`);
    const keys = Object.keys(cat.langs.en);
    for (const k of [...UNTESTED, 'not_run', 'heading_tested', 'heading_failed', 'heading_untested', 'repaired', 'not_repaired']) assert.ok(keys.includes(k), k);
    for (const [lang, t] of Object.entries(cat.langs)) {
        assert.deepEqual(Object.keys(t).sort(), [...keys].sort(), lang);
        assert.ok(t.repaired.includes('{text}') && t.not_repaired.includes('{text}'), lang);
        assert.ok(t.whatsapp_link_ok.includes('{number}'), lang);
        for (const v of Object.values(t)) assert.ok(typeof v === 'string' && v.trim() && !/<|https?:/.test(v), `${lang}: ${v}`);
    }
    assert.deepEqual(cat.machine.sort(), Object.keys(cat.langs).filter((l) => l !== 'en').sort(), 'every language but English is marked machine-translated');
});

test('older clients: one paragraph at the head of the notes, in the language', () => {
    const report = normalizeSelfTest(REPORT);
    const text = selfTestText(report, 'en');
    assert.match(text, /^Tried on a phone-sized screen: It opens without errors\. Fixed automatically: .* Couldn't test: Whether the order/);
    assert.equal(notesWithSelfTest({ changed: 'A shop.', unchecked: 'No person has tried it.' }, report, 'en').unchecked, `${text} No person has tried it.`);
    assert.equal(notesWithSelfTest(null, report, 'en'), null, 'no notes asked: none made up');
});

test('the switch, and storing beside the browser check', async () => {
    assert.equal(selfTestOn({}), false);
    assert.equal(selfTestOn({ SELF_TEST_ENABLED: 'true' }), true);
    const calls = [];
    const db = { from: () => ({ update: (payload) => ({ eq: async () => { calls.push(payload); return { error: null }; } }) }) };
    const quiet = async (fn) => { const l = console.log; console.log = () => {}; try { return await fn(); } finally { console.log = l; } };
    await quiet(() => storeBuildCheck(db, 'p1', { browser: 'passed', unresolved: 0 }, { selfTest: REPORT, env: { SELF_TEST_ENABLED: 'true' } }));
    assert.deepEqual(calls[0].build_check.selfTest.items.length, 4);
    assert.equal(calls[0].build_check.browser, 'passed');
    await quiet(() => storeBuildCheck(db, 'p1', { browser: 'passed', unresolved: 0 }, { selfTest: REPORT, env: {} }));
    assert.equal(calls[1].build_check.selfTest, undefined, 'off: not stored');
    await quiet(() => storeBuildCheck(db, 'p1', undefined, { selfTest: REPORT, env: { SELF_TEST_ENABLED: 'true' } }));
    assert.equal(calls[2].build_check.selfTest.kind, 'whatsapp', 'a self-test without a browser check is still kept');
});
