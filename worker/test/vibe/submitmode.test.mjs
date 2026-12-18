// The "submit" level in the builder (lib/submitmode.js): customer-facing order, booking and contact apps send without sign-in by default;
// a request that asks for customer accounts keeps sign-in; private apps are unchanged; everything is off unless SUBMIT_ENABLED is "true".
import test from 'node:test';
import assert from 'node:assert/strict';
import { createBackendPlan } from '../../lib/backendplan.js';
import { analyzeNeeds } from '../../lib/backendneeds.js';
import { parseSchemaFile, schemaProblems, scanDbUse } from '../../lib/dataschema.js';
import { SUBMIT_REFERENCE_HTML, SUBMIT_REFERENCE_SCHEMA, SUBMIT_SEND_NOTICE, SUBMIT_SEND_NOTICES, submitNoticeLanguage, hasSubmitNotice, VIBE_SUBMIT_RULE, NO_SUBMIT_PROBLEM, HONEYPOT_MISSING_PROBLEM, SUBMIT_NOTICE_PROBLEM, SUBMIT_INSERT_PROBLEM, SUBMIT_LIST_PROBLEM, SUBMIT_FIELDS_PROBLEM, submitOn } from '../../lib/submitmode.js';
import { withVibeRules, injectSdk } from '../../lib/vibe.js';
import { installFake } from '../../lib/vibeFake.js';
import { createFlowStore, flowKind, FLOW_SCRIPT } from '../../lib/flowcheck.js';
import { visitorTablesOnly } from '../../lib/browsercheck.js';
import { untestedFor } from '../../lib/selftest.js';
import { withSdkFlags } from '../../lib/sdkflags.js';
import fs from 'node:fs';

const BASE = '- Self-contained: must work offline\n- Use localStorage to persist data where appropriate\n- Use localStorage to persist user data where it makes sense';
const withEnv = (vars, fn) => {
    const was = Object.fromEntries(Object.keys(vars).map((k) => [k, process.env[k]]));
    for (const [k, v] of Object.entries(vars)) if (v === undefined) delete process.env[k]; else process.env[k] = v;
    try { return fn(); } finally { for (const [k, v] of Object.entries(was)) if (v === undefined) delete process.env[k]; else process.env[k] = v; }
};
const plan = (words, extra = {}) => createBackendPlan({ enabled: true, vibeOn: true, words, inbox: true, shared: true, ...extra });

// the four kinds of customer-facing prompt the owner named, in more than one language
const CUSTOMER = [
    'A cafe ordering app where customers order coffee and pastries for pickup',
    'Booking app for my hair salon: clients pick a service, a day and a time',
    'A simple contact form for my plumbing business website',
    'A WhatsApp bakery shop where customers order cakes',
    'tienda de ropa con pedidos por WhatsApp',
    'Une app de réservation pour mon salon de coiffure, les clients choisissent un créneau',
];
const ACCOUNTS = [
    'An ordering app for my bakery where customers have accounts and see their past orders',
    'A shop where customers sign in with their account to order',
    'Salon booking where clients log in to manage their appointments',
];
const PRIVATE = ['A todo list', 'A habit tracker with streaks', 'A budget tracker for my monthly expenses', 'a notes app with login so my notes are saved'];

test('the switch is off unless exactly "true"', () => {
    assert.equal(submitOn({}), false);
    assert.equal(submitOn({ SUBMIT_ENABLED: '1' }), false);
    assert.equal(submitOn({ SUBMIT_ENABLED: 'true' }), true);
});

test('café, salon, contact-form and WhatsApp-shop prompts are built on a submit table with no sign-in for customers', () => {
    for (const words of CUSTOMER) {
        const p = plan(words, { submit: true });
        assert.equal(p.required, true, words);
        const rules = p.rules(BASE);
        assert.match(rules, /THIS REQUEST TAKES ORDERS, BOOKINGS OR MESSAGES FROM CUSTOMERS/, words);
        assert.match(rules, /access "submit"/, words);
        assert.match(rules, /Customers NEVER sign in/, words);
        assert.ok(rules.includes(SUBMIT_SEND_NOTICES[submitNoticeLanguage(words)]), words);
        assert.doesNotMatch(rules, /THIS REQUEST NEEDS THE PLATFORM BACKEND/, words);
        assert.match(p.turn.rule, /TAKES ORDERS, BOOKINGS OR MESSAGES/, words);
        if (/whats ?app/i.test(words)) assert.match(rules, /open the WhatsApp link first/, words);
        else assert.doesNotMatch(rules, /open the WhatsApp link first/, words);
    }
});

test('prompts that ask for customer accounts keep sign-in (inbox), with the submit level on', () => {
    for (const words of ACCOUNTS) {
        assert.equal(analyzeNeeds(words).accounts, true, words);
        const rules = plan(words, { submit: true }).rules(BASE);
        assert.match(rules, /access "inbox"/, words);
        assert.doesNotMatch(rules, /access "submit"/, words);
        assert.match(rules, /THIS REQUEST NEEDS THE PLATFORM BACKEND/, words);
    }
});

test('private apps, and every prompt with the level off, are exactly as before', () => {
    for (const words of [...PRIVATE, ...CUSTOMER, ...ACCOUNTS]) {
        const off = plan(words, { submit: false });
        const before = createBackendPlan({ enabled: true, vibeOn: true, words, inbox: true, shared: true, submit: false });
        assert.equal(off.rules(BASE), before.rules(BASE), words);
        assert.doesNotMatch(off.rules(BASE), /access "submit"/, words);
    }
    for (const words of PRIVATE) {
        const on = plan(words, { submit: true }); const off = plan(words, { submit: false });
        assert.equal(on.rules(BASE), off.rules(BASE), words);
        assert.deepEqual(on.turn, off.turn, words);
        assert.equal(on.required, off.required, words);
    }
    // a WhatsApp shop with the level off stays a shop on WhatsApp links (no sign-in asked of customers)
    assert.equal(analyzeNeeds('tienda de ropa con pedidos por WhatsApp').scope, 'none');
    assert.equal(analyzeNeeds('tienda de ropa con pedidos por WhatsApp', { submit: true }).pairs, true);
});

const APP = { 'index.html': SUBMIT_REFERENCE_HTML, 'vibe.schema.json': SUBMIT_REFERENCE_SCHEMA };
const OK = { ok: true, hasApp: true, problems: [] };

test('the reference app passes every check; the plan records the submit table and leaves it open', () => {
    withEnv({ SUBMIT_ENABLED: 'true' }, () => {
        assert.equal(parseSchemaFile(SUBMIT_REFERENCE_SCHEMA).ok, true);
        assert.deepEqual(schemaProblems(APP), []);
        const p = plan(CUSTOMER[0], { submit: true });
        assert.equal(p.check(APP, OK, 0), OK);
        const done = p.finish(APP);
        assert.equal(JSON.parse(done.files['vibe.schema.json']).tables.orders.access, 'submit');
        assert.equal(done.record.submit, true);
        assert.equal(done.record.used, true);
    });
    withEnv({ SUBMIT_ENABLED: undefined }, () => assert.equal(parseSchemaFile(SUBMIT_REFERENCE_SCHEMA).ok, false, 'the proxy would refuse it too'));
});

test('a first draft with sign-in and an inbox table is sent back once; a submit table outside a customer request is closed', () => {
    const p = plan(CUSTOMER[0], { submit: true });
    const inboxDraft = { 'index.html': '<script src="vibe.js"></script><script>vibe.auth.user();vibe.db.from("orders").insert({items:"x"})</script>', 'vibe.schema.json': '{"version":1,"tables":{"orders":{"access":"inbox","columns":{"items":{"type":"text"}}}}}' };
    assert.ok(p.check(inboxDraft, OK, 0).problems.includes(NO_SUBMIT_PROBLEM));
    assert.equal(p.check(inboxDraft, OK, 0).soft, true);
    // private app: a submit table is not what was asked, and becomes owner
    const todo = plan(PRIVATE[0], { submit: true });
    const sneaky = { ...APP };
    assert.match(todo.check(sneaky, OK, 0).problems.join(' '), /uses access "submit"/);
    assert.equal(JSON.parse(todo.finish(sneaky).files['vibe.schema.json']).tables.orders.access, 'owner');
    // accounts asked for: inbox, so a submit table is closed too
    const acc = plan(ACCOUNTS[0], { submit: true });
    assert.equal(JSON.parse(acc.finish(APP).files['vibe.schema.json']).tables.orders.access, 'owner');
    // an existing table is never switched to submit
    const existing = { 'index.html': 'x', 'vibe.schema.json': '{"version":1,"tables":{"orders":{"access":"owner","columns":{"name":{"type":"text"},"contact":{"type":"text"}}}}}' };
    const edit = createBackendPlan({ enabled: true, vibeOn: true, kind: 'change', words: CUSTOMER[0], existing, inbox: true, submit: true });
    assert.equal(JSON.parse(edit.finish(APP).files['vibe.schema.json']).tables.orders.access, 'owner');
    // a table that already was submit is left alone on a later change
    const kept = createBackendPlan({ enabled: true, vibeOn: true, kind: 'change', words: 'make the button blue', existing: APP, inbox: true, submit: true });
    assert.equal(JSON.parse(kept.finish(APP).files['vibe.schema.json']).tables.orders.access, 'submit');
});

test('schema checks: insert into a submit table, a visitor list, a send without name or contact, no honeypot or notice', () => {
    withEnv({ SUBMIT_ENABLED: 'true' }, () => {
        const html = (js, extra = '') => ({ 'vibe.schema.json': SUBMIT_REFERENCE_SCHEMA, 'index.html': `<script src="vibe.js"></script><input name="vb_hp" tabindex="-1"><p>${SUBMIT_SEND_NOTICE}</p>${extra}<script>${js}</script>` });
        const probs = (js, extra) => schemaProblems(html(js, extra));
        assert.ok(probs('vibe.db.from("orders").insert({ name: "a", contact: "b", items: "c" })').includes(SUBMIT_INSERT_PROBLEM('orders')));
        assert.ok(probs('vibe.db.from("orders").submit({ name: "a", contact: "b", items: "c" }); vibe.db.from("orders").select()').includes(SUBMIT_LIST_PROBLEM('orders')));
        assert.ok(!probs('vibe.db.from("orders").submit({ name: "a", contact: "b", items: "c" }); vibe.auth.isMaker().then(function(m){ if (m) vibe.db.from("orders").select(); })').includes(SUBMIT_LIST_PROBLEM('orders')), 'the maker view is fine');
        assert.ok(probs('vibe.db.from("orders").submit({ items: "c" })').includes(SUBMIT_FIELDS_PROBLEM('orders')));
        assert.deepEqual(probs('vibe.db.from("orders").submit({ name: n, contact: c, items: i })'), [], 'no vibe.auth needed to send');
        const bare = schemaProblems({ 'vibe.schema.json': SUBMIT_REFERENCE_SCHEMA, 'index.html': '<script src="vibe.js"></script><script>vibe.db.from("orders").submit({ name: n, contact: c, items: i })</script>' });
        assert.ok(bare.includes(HONEYPOT_MISSING_PROBLEM));
        assert.ok(bare.includes(SUBMIT_NOTICE_PROBLEM));
        const noName = parseSchemaFile('{"version":1,"tables":{"orders":{"access":"submit","columns":{"items":{"type":"text"}}}}}');
        assert.match(noName.problems.join(' '), /needs text columns "name" and "contact"/);
        assert.deepEqual(scanDbUse({ 'a.js': 'vibe.db.from("orders").submit({ name: n, contact: c })' }).calls[0].writes, ['name', 'contact']);
    });
});

test('the platform rules mention the level only when it is on', () => {
    assert.ok(withVibeRules('R', true, { submit: true }).includes(VIBE_SUBMIT_RULE));
    assert.ok(!withVibeRules('R', true, { submit: false }).includes(VIBE_SUBMIT_RULE));
    assert.equal(withVibeRules('R', false, { submit: true, track: false }), 'R');
});

test('the SDK block ships when the level is on or the app already sends with submit', () => {
    const sdk = fs.readFileSync(new URL('../../assets/vibe.js', import.meta.url), 'utf8');
    const page = (js) => ({ 'index.html': `<script src="vibe.js"></script><script>${js}</script>` });
    assert.equal(injectSdk(page('vibe.db.from("t").select()'), { sdk, enabled: true, submit: false })['vibe.js'], withSdkFlags(sdk));
    assert.match(injectSdk(page('vibe.db.from("t").select()'), { sdk, enabled: true, submit: true })['vibe.js'], /BEGIN vibe\.db\.submit/);
    assert.match(injectSdk(page('vibe.db.from("orders").submit({ name: n })'), { sdk, enabled: true, submit: false })['vibe.js'], /BEGIN vibe\.db\.submit/, 'a change never takes the send away');
});

test('the check fake sends and reads back like the server, with the same name and contact rules', async () => {
    const w = { vibe: { api() {}, ai: {} } }; installFake(w);
    const t = w.vibe.db.from('orders');
    const r = await t.submit({ name: 'Ana', contact: '+34 612 345 678', items: 'x' });
    assert.ok(r.id && r.receipt);
    assert.equal((await t.receipt(r.receipt)).name, 'Ana');
    await assert.rejects(() => t.submit({ name: '', contact: 'a@b.co' }), (e) => e.code === 'name_invalid');
    await assert.rejects(() => t.submit({ name: 'Ana', contact: '123' }), (e) => e.code === 'contact_invalid');
    await assert.rejects(() => t.submit({ name: 'Ana', contact: 'a@b.co', id: 'x' }), (e) => e.code === 'bad_request');
});

test('flow check, first-visitor check and self-test know the level', () => {
    const spec = JSON.parse(SUBMIT_REFERENCE_SCHEMA);
    assert.equal(flowKind(APP, { spec }), null, 'no flow fits a send nobody sees again');
    const store = createFlowStore(spec);
    const sent = store.handle('visitor-a', { op: 'submit', table: 'orders', rows: [{ name: 'Ana', contact: 'a@b.co', items: 'x' }] });
    assert.ok(sent.receipt);
    assert.deepEqual(store.handle('visitor-b', { op: 'select', table: 'orders' }), { error: 'unauthenticated', status: 401 });
    assert.deepEqual(store.handle('visitor-a', { op: 'insert', table: 'orders', rows: [{}] }), { error: 'use_submit', status: 400 });
    assert.match(FLOW_SCRIPT, /submit:function/);
    assert.equal(visitorTablesOnly(APP), true);
    assert.ok(untestedFor(APP, { spec }).includes('maker_inbox'));
});

test('the notice exists in the 12 VibeBuild languages, one sentence each, all different', () => {
    const keys = ['en', 'es', 'fr', 'de', 'ja', 'zh', 'zh-TW', 'zh-HK', 'ko', 'pt', 'it', 'hi'];
    assert.deepEqual(Object.keys(SUBMIT_SEND_NOTICES).sort(), [...keys].sort());
    assert.equal(SUBMIT_SEND_NOTICES.en, SUBMIT_SEND_NOTICE);
    assert.equal(new Set(Object.values(SUBMIT_SEND_NOTICES)).size, 12);
    for (const v of Object.values(SUBMIT_SEND_NOTICES)) assert.ok(v.length > 10 && !v.includes('"'), v);
    for (const v of Object.values(SUBMIT_SEND_NOTICES)) assert.ok(VIBE_SUBMIT_RULE.includes(v), v);
});

test('the notice language follows the request, English when it is none of the 12', () => {
    const cases = {
        'A cafe ordering app where customers order coffee for pickup': 'en',
        'tienda de ropa con pedidos por WhatsApp para mis clientes': 'es',
        'Une app de réservation pour mon salon de coiffure, les clients choisissent un créneau': 'fr',
        'Eine Bestell-App für meine Bäckerei, damit die Kunden Kuchen bestellen können': 'de',
        'カフェの注文アプリ。お客さんがコーヒーを注文できる': 'ja',
        '一个咖啡店点单应用，顾客可以在网页上下单': 'zh',
        '一個咖啡店點單應用程式，顧客可以在網頁上訂單': 'zh-TW',
        '香港茶餐廳嘅外賣訂單網頁，客人喺度落單': 'zh-HK',
        '카페 주문 앱, 손님이 커피를 주문할 수 있게': 'ko',
        'um app de pedidos para minha padaria onde os clientes possam fazer pedidos': 'pt',
        'una app per gli ordini della mia pasticceria dove i clienti possono ordinare le torte': 'it',
        'मेरी बेकरी के लिए ऑर्डर ऐप जहाँ ग्राहक केक ऑर्डर कर सकें': 'hi',
        'Приложение для заказов в моей пекарне': 'en',
    };
    for (const [words, lang] of Object.entries(cases)) assert.equal(submitNoticeLanguage(words), lang, words);
    assert.equal(submitNoticeLanguage(undefined), 'en');
});

test('a Spanish request is told the Spanish notice, and the check accepts it', () => {
    const words = 'tienda de ropa con pedidos por WhatsApp para mis clientes';
    const rules = plan(words, { submit: true }).rules(BASE);
    assert.ok(rules.includes(`show exactly this notice: "${SUBMIT_SEND_NOTICES.es}"`));
    assert.ok(hasSubmitNotice(`<p>${SUBMIT_SEND_NOTICES.es}</p>`));
    assert.ok(hasSubmitNotice(`<p>${SUBMIT_SEND_NOTICES['zh-HK']}</p>`));
    assert.ok(!hasSubmitNotice('<p>Lo que envías aquí es privado.</p>'));
    for (const v of Object.values(SUBMIT_SEND_NOTICES)) assert.ok(SUBMIT_NOTICE_PROBLEM.includes(v), v);
});
