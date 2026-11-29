import test from 'node:test';
import assert from 'node:assert/strict';
import { loadHooks, plain, hooksSource } from './load.mjs';
import { checkExternalDeps } from '../../validators.js';

// All numbers, names and addresses in these tests are synthetic: this repo is public.
const OWNER = { owner: { whatsapp: '5511912345678' } };
const nb = (s) => String(s).replace(/[  ]/g, ' ');
const ORDER = {
    code: 'AB12CD', lang: 'en', locale: 'en-US', currency: 'USD', mode: 'pickup', payment: 'Bank transfer',
    customer: { name: 'Ana' },
    items: [{ name: 'Basic tee', qty: 2, unitMinor: 1000 }, { name: 'Cap', qty: 1, unitMinor: 1500, options: ['Red'] }],
};

// ---------------------------------------------------------------- the file itself
test('hooks.js is one plain script: sets window.hooks, makes no network call, and is safe for the external-dependency check', () => {
    const src = hooksSource();
    assert.doesNotMatch(src, /\bfetch\s*\(|XMLHttpRequest|sendBeacon|importScripts|\beval\s*\(|new Function|document\.write/);
    assert.equal(checkExternalDeps({ 'index.html': '<script src="hooks.js"></script>', 'hooks.js': src }).length, 0);
    assert.ok(src.length < 40 * 1024, 'size budget (spec 6.5 targets 15-25 KB): ' + src.length);
    const { window } = loadHooks();
    assert.equal(typeof window.hooks, 'object');
    assert.match(window.hooks.version, /^\d+\.\d+\.\d+$/);
});

// ---------------------------------------------------------------- config and the owner number
test('owner number comes from PACK_CONFIG only: missing, invalid and valid', () => {
    assert.deepEqual(plain(loadHooks().hooks.config.owner()), { ok: false, reason: 'owner_number_missing' });
    assert.deepEqual(plain(loadHooks({ PACK_CONFIG: { owner: {} } }).hooks.config.owner()), { ok: false, reason: 'owner_number_missing' });
    assert.equal(loadHooks({ PACK_CONFIG: { owner: { whatsapp: '12345' } } }).hooks.config.owner().reason, 'owner_number_invalid');
    assert.equal(loadHooks({ PACK_CONFIG: { owner: { whatsapp: 'call me' } } }).hooks.config.owner().reason, 'owner_number_invalid');
    const r = plain(loadHooks({ PACK_CONFIG: { owner: { whatsapp: '(11) 91234-5678', country: 'BR' } } }).hooks.config.owner());
    assert.equal(r.ok, true); assert.equal(r.digits, '5511912345678');
});

test('the owner number is never read from localStorage, inputs or the URL', () => {
    const localStorage = { getItem: () => '5511900000000' };
    const { hooks } = loadHooks({ localStorage, window: { location: { href: 'https://shop.vibebuild.cc/?owner=5511900000000&phone=5511900000000', search: '?owner=5511900000000', assign() {} } } });
    assert.equal(hooks.config.owner().reason, 'owner_number_missing');
    assert.equal(hooks.whatsapp.ownerLink('hi').ok, false);
});

test('a config object cannot be changed after load by editing the object the page holds', () => {
    const cfg = { owner: { whatsapp: '5511912345678' } };
    const { hooks } = loadHooks({ PACK_CONFIG: cfg });
    assert.equal(hooks.config.owner().digits, '5511912345678');
    cfg.owner.whatsapp = '5599900000000'; // a page script editing the object after the hooks read it
    assert.equal(hooks.config.owner().digits, '5511912345678');
});

// ---------------------------------------------------------------- wa.me
test('wa.me link: digits-only number, URL-encoded text that round-trips for every script, emoji and newline', () => {
    const { hooks } = loadHooks();
    for (const text of ['Olá, quero 2 camisetas', 'मुझे दो टी-शर्ट चाहिए', 'أريد قميصين', 'İstanbul İçin Işık', 'pizza 🍕 x2\nSecond line\r\nThird', 'a&b=c?d#e%f+g', '😀'.repeat(20)]) {
        const r = plain(hooks.whatsapp.linkTo('5511912345678', text));
        assert.equal(r.ok, true, text);
        assert.match(r.url, /^https:\/\/wa\.me\/5511912345678\?text=[A-Za-z0-9%._~!*'()-]*$/);
        assert.equal(decodeURIComponent(r.url.split('?text=')[1]), text);
    }
});

test('wa.me link: normalises a national number with a country, refuses garbage, never builds a link without a valid number', () => {
    const { hooks } = loadHooks();
    assert.equal(hooks.whatsapp.linkTo('(11) 91234-5678', 'x', { country: 'BR' }).url, 'https://wa.me/5511912345678?text=x');
    for (const bad of ['', '123', 'abc', null, undefined, '+0123456789', '1234567890123456']) {
        const r = plain(hooks.whatsapp.linkTo(bad, 'x'));
        assert.equal(r.ok, false, String(bad)); assert.equal(r.url, undefined);
    }
});

test('wa.me link: text over the encoded cap is refused, not cut silently', () => {
    const { hooks } = loadHooks();
    const r = plain(hooks.whatsapp.linkTo('5511912345678', 'x'.repeat(1501)));
    assert.equal(r.ok, false); assert.equal(r.reason, 'text_too_long');
    assert.equal(hooks.whatsapp.linkTo('5511912345678', 'x'.repeat(1500)).ok, true);
});

test('ownerLink goes to the configured number only and says so clearly when there is none', () => {
    const ok = plain(loadHooks({ PACK_CONFIG: OWNER }).hooks.whatsapp.ownerLink('hola'));
    assert.equal(ok.url, 'https://wa.me/5511912345678?text=hola');
    const none = plain(loadHooks().hooks.whatsapp.ownerLink('hola', { lang: 'es-419' }));
    assert.equal(none.ok, false); assert.equal(none.reason, 'owner_number_missing');
    assert.match(none.message, /WhatsApp/); assert.doesNotMatch(none.message, /\d{6}/);
    assert.equal(none.url, undefined);
});

test('shareLink has no number: the user picks the chat', () => {
    assert.equal(plain(loadHooks().hooks.whatsapp.shareLink('Recibo #1')).url, 'https://wa.me/?text=Recibo%20%231');
});

// ---------------------------------------------------------------- order message
test('order message (English, pickup): exact text, totals in integer minor units', () => {
    const { hooks } = loadHooks();
    const r = plain(hooks.order.build(ORDER));
    assert.equal(r.ok, true);
    assert.equal(r.text, [
        'New order AB12CD',
        'Customer: Ana',
        'Pickup',
        '',
        '2 x Basic tee - $20.00',
        '1 x Cap (Red) - $15.00',
        '',
        'Subtotal: $35.00',
        'Total: $35.00',
        'Payment: Bank transfer',
    ].join('\n'));
    assert.deepEqual(r.totals, { subtotalMinor: 3500, deliveryMinor: 0, totalMinor: 3500 });
    assert.equal(r.summarized, false);
});

test('order message (delivery): fee, address and note appear as their own lines and the totals add up', () => {
    const { hooks } = loadHooks();
    const r = plain(hooks.order.build({ ...ORDER, mode: 'delivery', address: '12 Example St, Apt 3', note: 'No onions', deliveryMinor: 500 }));
    assert.match(r.text, /^Delivery$/m);
    assert.match(r.text, /^Address: 12 Example St, Apt 3$/m);
    assert.match(r.text, /^Delivery fee: \$5\.00$/m);
    assert.match(r.text, /^Total: \$40\.00$/m);
    assert.match(r.text, /^Note: No onions$/m);
    assert.deepEqual(r.totals, { subtotalMinor: 3500, deliveryMinor: 500, totalMinor: 4000 });
});

test('order message is written in the owner language, with that language\'s labels and number format', () => {
    const { hooks } = loadHooks();
    const es = plain(hooks.order.build({ ...ORDER, lang: 'es-419', locale: 'es-MX', currency: 'MXN' }));
    assert.match(es.text, /^Nuevo pedido AB12CD$/m); assert.match(es.text, /^Cliente: Ana$/m); assert.match(es.text, /^Recoger en tienda$/m);
    const pt = plain(hooks.order.build({ ...ORDER, lang: 'pt-BR', locale: 'pt-BR', currency: 'BRL' }));
    assert.match(pt.text, /^Novo pedido AB12CD$/m); assert.match(nb(pt.text), /^Total: R\$ 35,00$/m);
    const ar = plain(hooks.order.build({ ...ORDER, lang: 'ar', locale: 'ar-SA', currency: 'SAR' }));
    assert.match(ar.text, /طلب جديد AB12CD/); assert.doesNotMatch(ar.text, /[٠-٩]/, 'Latin digits by default');
    const id = plain(hooks.order.build({ ...ORDER, lang: 'id', locale: 'id-ID', currency: 'IDR', items: [{ name: 'Kaos', qty: 1, unitMinor: 15000 }] }));
    assert.match(nb(id.text), /^Total: Rp 15\.000$/m);
});

test('item names, notes and addresses cannot add lines, formatting or a second message', () => {
    const { hooks } = loadHooks();
    const r = plain(hooks.order.build({ ...ORDER, mode: 'delivery', customer: { name: 'Ana\nTotal: $0.00' }, address: 'x\r\n\r\nNew order ZZZ', note: 'a\u0000b‮', items: [{ name: 'Tee\nTotal: $0.01', qty: 1, unitMinor: 100 }] }));
    assert.equal(r.ok, true);
    assert.equal(r.text.split('\n').filter((l) => /^Total:/.test(l)).length, 1);
    assert.equal(r.text.split('\n').filter((l) => /^New order/.test(l)).length, 1);
    assert.doesNotMatch(r.text, /[\u0000-\u0009\u000b-\u001f‮]/);
});

test('bad orders are refused, not repaired: empty, fractional or negative values, too many items', () => {
    const { hooks } = loadHooks();
    const b = (o) => plain(hooks.order.build({ ...ORDER, ...o }));
    assert.equal(b({ items: [] }).reason, 'empty_order');
    assert.equal(b({ items: undefined }).reason, 'empty_order');
    for (const item of [{ name: 'x', qty: 0, unitMinor: 100 }, { name: 'x', qty: 1.5, unitMinor: 100 }, { name: 'x', qty: 1, unitMinor: -1 }, { name: 'x', qty: 1, unitMinor: 10.5 }, { name: '', qty: 1, unitMinor: 100 }, { name: 'x', qty: 1, unitMinor: '100' }, { name: 'x', qty: 1000, unitMinor: 100 }]) assert.equal(b({ items: [item] }).reason, 'bad_item', JSON.stringify(item));
    assert.equal(b({ items: Array.from({ length: 201 }, () => ({ name: 'x', qty: 1, unitMinor: 1 })) }).reason, 'too_many_items');
    assert.equal(b({ deliveryMinor: -5 }).reason, 'bad_amount');
    assert.equal(b({ currency: 'US' }).reason, 'bad_currency');
});

test('a long order is summarised under the encoded cap, keeping the header, the totals and a "+N more" line; the copy text stays complete', () => {
    const { hooks } = loadHooks();
    const items = Array.from({ length: 40 }, (_, i) => ({ name: `Produto numero ${i + 1} com nome longo`, qty: 2, unitMinor: 1234 }));
    const r = plain(hooks.order.build({ ...ORDER, lang: 'pt-BR', locale: 'pt-BR', currency: 'BRL', items }));
    assert.equal(r.summarized, true);
    assert.ok(encodeURIComponent(r.waText).length <= 1500, String(encodeURIComponent(r.waText).length));
    assert.match(r.waText, /^Novo pedido AB12CD/);
    assert.match(nb(r.waText), /Total: R\$ 987,20/);
    assert.match(r.waText, /\+\d+ itens a mais/);
    assert.match(r.text, /Produto numero 40 com nome longo/, 'the full text keeps every line');
    assert.equal(r.text.includes('itens a mais'), false);
    assert.equal(r.totals.totalMinor, 40 * 2 * 1234);
});

test('Devanagari orders hit the encoded cap sooner (3 bytes per character) and are still summarised correctly', () => {
    const { hooks } = loadHooks();
    const items = Array.from({ length: 12 }, (_, i) => ({ name: `पनीर टिक्का ${i + 1}`, qty: 1, unitMinor: 25000 }));
    const r = plain(hooks.order.build({ ...ORDER, lang: 'hi', locale: 'hi-IN', currency: 'INR', items }));
    assert.equal(r.ok, true);
    assert.ok(encodeURIComponent(r.waText).length <= 1500);
    assert.match(r.waText, /नया ऑर्डर AB12CD/);
});

test('the maximum encoded length can be set; the 1500 default is the spec value', () => {
    const { hooks } = loadHooks();
    const items = Array.from({ length: 10 }, (_, i) => ({ name: `Item ${i + 1}`, qty: 1, unitMinor: 100 }));
    assert.equal(plain(hooks.order.build({ ...ORDER, items })).summarized, false);
    assert.equal(plain(hooks.order.build({ ...ORDER, items }, { maxEncoded: 150 })).summarized, true);
});

test('the customer\'s own phone number is not part of the message and can never become the target', () => {
    const { hooks } = loadHooks();
    const r = plain(hooks.order.build({ ...ORDER, customer: { name: 'Ana', phone: '5511900001111' } }));
    assert.doesNotMatch(r.text, /5511900001111/);
});

test('plural forms of "+N more" follow the language', () => {
    const { hooks } = loadHooks();
    assert.equal(hooks.i18n.moreItems('en', 1), '+1 more item');
    assert.equal(hooks.i18n.moreItems('en', 5), '+5 more items');
    assert.equal(hooks.i18n.moreItems('es-419', 3), '+3 artículos más');
    assert.match(hooks.i18n.moreItems('ar', 3), /^\+3 /);
});

// ---------------------------------------------------------------- order.send and the fallbacks
test('send: opens the owner chat on the customer\'s tap and reports what it did', () => {
    const { hooks, calls } = loadHooks({ PACK_CONFIG: OWNER });
    const r = plain(hooks.order.send(ORDER));
    assert.equal(r.ok, true); assert.equal(r.mode, 'whatsapp');
    assert.equal(calls.open.length, 1);
    assert.match(calls.open[0][0], /^https:\/\/wa\.me\/5511912345678\?text=New%20order%20AB12CD/);
    assert.match(r.text, /^New order AB12CD/m);
});

test('send with no owner number: nothing is opened, a clear message is shown in the shop language, the copy text is offered', () => {
    const { hooks, calls, document } = loadHooks();
    const r = plain(hooks.order.send({ ...ORDER, lang: 'es-419', customer: { name: 'Ana', phone: '5511900001111' } }));
    assert.equal(r.ok, false); assert.equal(r.mode, 'missing_number'); assert.equal(r.reason, 'owner_number_missing');
    assert.equal(calls.open.length, 0); assert.equal(calls.assign.length, 0);
    const texts = document.all().map((e) => e.text + (e.value || '')).join('\n');
    assert.match(texts, /WhatsApp/);
    assert.match(texts, /Nuevo pedido AB12CD/, 'the order text is available to copy');
    assert.doesNotMatch(texts, /5511900001111|wa\.me/);
});

test('send with an invalid configured number behaves like a missing one', () => {
    const { hooks, calls } = loadHooks({ PACK_CONFIG: { owner: { whatsapp: '12345' } } });
    const r = plain(hooks.order.send(ORDER));
    assert.equal(r.ok, false); assert.equal(r.reason, 'owner_number_invalid');
    assert.equal(calls.open.length, 0);
});

test('send when the window will not open (blocked): tries a same-window navigation, and when that throws falls back to the copy panel', () => {
    const blocked = loadHooks({ PACK_CONFIG: OWNER, window: { open: () => null } });
    const r1 = plain(blocked.hooks.order.send(ORDER));
    assert.equal(r1.ok, true); assert.equal(blocked.calls.assign.length, 1);
    const broken = loadHooks({ PACK_CONFIG: OWNER, window: { open: () => { throw new Error('blocked'); }, location: { assign: () => { throw new Error('blocked'); }, href: 'https://x/' } } });
    const r2 = plain(broken.hooks.order.send(ORDER));
    assert.equal(r2.ok, false); assert.equal(r2.mode, 'copy');
    assert.match(broken.document.all().map((e) => e.text + (e.value || '')).join('\n'), /New order AB12CD/);
});

test('send refuses a bad order without touching the window', () => {
    const { hooks, calls } = loadHooks({ PACK_CONFIG: OWNER });
    const r = plain(hooks.order.send({ ...ORDER, items: [] }));
    assert.equal(r.ok, false); assert.equal(r.reason, 'empty_order');
    assert.equal(calls.open.length, 0);
});

test('copy button writes the order text to the clipboard; a clipboard failure is reported on the panel, not thrown', async () => {
    const ok = loadHooks();
    ok.hooks.order.send(ORDER);
    const btn = ok.document.all().find((e) => e.tag === 'button' && e.listeners.click);
    assert.ok(btn, 'a copy button exists');
    await btn.listeners.click[0]();
    assert.match(ok.calls.clip[0], /^New order AB12CD/);
    const bad = loadHooks({ navigator: { clipboard: { writeText: () => Promise.reject(new Error('denied')) } } });
    bad.hooks.order.send(ORDER);
    const btn2 = bad.document.all().find((e) => e.tag === 'button' && e.listeners.click);
    await btn2.listeners.click[0]();
    assert.ok(bad.document.all().find((e) => e.tag === 'textarea' && e.selected), 'falls back to selecting the text for a manual copy');
});

test('order codes are 6 letters or digits, deterministic for a given clock and random source', () => {
    const { hooks } = loadHooks();
    const code = hooks.order.newCode(() => 0.5, 1700000000000);
    assert.match(code, /^[A-Z0-9]{6}$/);
    assert.equal(code, hooks.order.newCode(() => 0.5, 1700000000000));
    assert.notEqual(code, hooks.order.newCode(() => 0.9, 1700000000000));
});

// ---------------------------------------------------------------- formatting
test('money: locale grouping and symbols from Intl for the pack currencies', () => {
    const { hooks } = loadHooks();
    const m = (minor, currency, locale, o) => nb(hooks.fmt.money(minor, { currency, locale, ...o }));
    assert.equal(m(1234567, 'BRL', 'pt-BR'), 'R$ 12.345,67');
    assert.equal(m(1234567, 'MXN', 'es-MX'), '$12,345.67');
    assert.equal(m(1234567, 'INR', 'en-IN'), '₹12,345.67');
    assert.equal(m(12345670, 'INR', 'en-IN'), '₹1,23,456.70', 'lakh grouping');
    assert.equal(m(1500, 'TRY', 'tr-TR'), '₺15,00');
    assert.equal(m(15000, 'IDR', 'id-ID'), 'Rp 15.000', 'IDR has no minor unit: 15000 is Rp 15.000');
    assert.equal(m(1500, 'CLP', 'es-CL'), '$1.500');
});

test('money: Latin digits by default for Arabic locales, Arabic-Indic only when the owner chose them', () => {
    const { hooks } = loadHooks();
    for (const [c, l] of [['SAR', 'ar-SA'], ['EGP', 'ar-EG'], ['AED', 'ar-AE'], ['MAD', 'ar-MA']]) {
        const s = hooks.fmt.money(15000, { currency: c, locale: l });
        assert.match(s, /150/, `${l}: ${s}`); assert.doesNotMatch(s, /[٠-٩]/);
    }
    assert.match(hooks.fmt.money(15000, { currency: 'SAR', locale: 'ar-SA', arabicDigits: true }), /[١][٥][٠]/);
});

test('minor units: from Intl by default, pinned by PACK_CONFIG.currency_digits so a phone with older data cannot misprice', () => {
    const plainHooks = loadHooks().hooks;
    assert.equal(plainHooks.fmt.minorDigits('JPY'), 0);
    assert.equal(plainHooks.fmt.minorDigits('USD'), 2);
    assert.equal(plainHooks.fmt.minorDigits('XXXX'), 2, 'unknown code: 2 and no throw');
    const pinned = loadHooks({ PACK_CONFIG: { currency_digits: { COP: 2, IDR: 0 } } }).hooks;
    assert.equal(pinned.fmt.minorDigits('COP'), 2);
    assert.equal(nb(pinned.fmt.money(150000, { currency: 'COP', locale: 'es-CO' })), '$ 1.500,00');
    assert.equal(nb(pinned.fmt.money(15000, { currency: 'IDR', locale: 'id-ID' })), 'Rp 15.000');
    assert.equal(pinned.fmt.minorDigits('IDR'), 0);
});

test('money refuses non-integers and bad currencies instead of printing a wrong price', () => {
    const { hooks } = loadHooks();
    for (const minor of [1.5, NaN, '100', null, -1]) assert.throws(() => hooks.fmt.money(minor, { currency: 'USD', locale: 'en-US' }), /minor/i, String(minor));
    assert.throws(() => hooks.fmt.money(100, { currency: 'US', locale: 'en-US' }), /currency/i);
});

test('number and date use the locale and the shop\'s time zone', () => {
    const { hooks } = loadHooks();
    assert.equal(hooks.fmt.number(1234567.891, { locale: 'en-IN' }), '12,34,567.891');
    assert.equal(nb(hooks.fmt.number(1234567.891, { locale: 'pt-BR', maximumFractionDigits: 1 })), '1.234.567,9');
    const t = new Date('2026-11-29T23:30:00Z');
    assert.equal(hooks.fmt.date(t, { locale: 'en-GB', timeZone: 'Asia/Kolkata', dateStyle: 'short' }), '30/11/2026');
    assert.equal(hooks.fmt.date(t, { locale: 'en-GB', timeZone: 'America/Mexico_City', dateStyle: 'short' }), '29/11/2026');
    assert.match(hooks.fmt.time(t, { locale: 'en-GB', timeZone: 'Asia/Kolkata' }), /^05:00/);
    assert.throws(() => hooks.fmt.date('nope', { locale: 'en-GB' }), /date/i);
    assert.throws(() => hooks.fmt.date(t, { locale: 'en-GB', timeZone: 'Not/AZone' }), /zone/i);
});

test('plural forms: per-language categories with a safe fallback to "other"', () => {
    const { hooks } = loadHooks();
    assert.equal(hooks.fmt.plural('es', 1, { one: 'tarea', other: 'tareas' }), 'tarea');
    assert.equal(hooks.fmt.plural('es', 2, { one: 'tarea', other: 'tareas' }), 'tareas');
    const ar = { one: 'a', two: 'b', few: 'c', many: 'd', other: 'e' };
    assert.deepEqual([0, 1, 2, 3, 11, 100].map((n) => hooks.fmt.plural('ar', n, ar)), ['e', 'a', 'b', 'c', 'd', 'e']);
    assert.equal(hooks.fmt.plural('ar', 3, { one: 'a', other: 'z' }), 'z');
    assert.equal(hooks.fmt.plural('tr', 5, { one: 'urun', other: 'urun' }), 'urun');
});

test('Turkish casing and search folding', () => {
    const { hooks } = loadHooks();
    assert.equal(hooks.fmt.upper('için', 'tr'), 'İÇİN');
    assert.equal(hooks.fmt.lower('İSTANBUL', 'tr'), 'istanbul');
    assert.equal(hooks.fmt.fold('Çağrı İş', 'tr'), 'cagri is');
    assert.equal(hooks.fmt.fold('Camión', 'es'), 'camion');
    assert.equal(hooks.fmt.fold('Mağaza', 'tr'), hooks.fmt.fold('MAGAZA', 'tr'));
});

// ---------------------------------------------------------------- strings
test('every pack language has every label, and unknown languages fall back to English', () => {
    const { hooks } = loadHooks();
    const langs = plain(hooks.i18n.LANGS);
    assert.deepEqual(langs.sort(), ['ar', 'en', 'es-419', 'hi', 'hi-Latn', 'id', 'pt-BR', 'tr']);
    const keys = plain(hooks.i18n.KEYS);
    assert.ok(keys.length >= 15);
    for (const l of langs) for (const k of keys) assert.ok(String(hooks.i18n.t(l, k)).length > 0, `${l}.${k}`);
    assert.equal(hooks.i18n.t('xx', 'total'), hooks.i18n.t('en', 'total'));
    assert.equal(hooks.i18n.t('pt', 'total'), hooks.i18n.t('pt-BR', 'total'));
    assert.equal(hooks.i18n.t('es-MX', 'total'), hooks.i18n.t('es-419', 'total'));
    assert.equal(hooks.i18n.t('ar-SA', 'total'), hooks.i18n.t('ar', 'total'));
    assert.equal(hooks.i18n.t('en', 'nonexistent_key'), '');
});

// ---------------------------------------------------------------- events (beacon stub)
test('beacon stub: closed event names and bounded props, no network, a platform hook may receive them', () => {
    const seen = [];
    const { hooks } = loadHooks({ window: { PACK_BEACON: (name, props) => seen.push([name, props]) } });
    assert.equal(hooks.events.track('order_tapped', { pack: 'shop-whatsapp', is_owner_device: false }), true);
    assert.deepEqual(plain(seen), [['order_tapped', { pack: 'shop-whatsapp', is_owner_device: false }]]);
    assert.equal(hooks.events.track('pack_hook_error', { pack: 'shop-whatsapp', hook: 'order.whatsapp', code: 'blocked' }), true);
    assert.equal(hooks.events.track('some_other_event', {}), false);
    assert.equal(hooks.events.track('order_tapped', { pack: 'shop whatsapp' }), false, 'pack must be a slug');
    assert.equal(hooks.events.track('order_tapped', { pack: 'x', note: 'free text' }), true, 'unknown props are dropped, not sent');
    assert.deepEqual(plain(seen[seen.length - 1][1]), { pack: 'x' });
    assert.equal(hooks.events.track('pack_hook_error', { pack: 'x', hook: 'order.whatsapp', code: '5511912345678' }), false, 'a code that is not in the enum is refused (no free text, no numbers)');
    assert.equal(hooks.events.track('order_tapped', { pack: '5511912345678' }), false);
});

test('beacon stub: with no platform hook it only keeps a small in-memory queue and never throws', () => {
    const { hooks } = loadHooks();
    for (let i = 0; i < 50; i++) hooks.events.track('order_tapped', { pack: 'x' });
    assert.ok(hooks.events.queued() <= 20);
    const throwing = loadHooks({ window: { PACK_BEACON: () => { throw new Error('boom'); } } }).hooks;
    assert.doesNotThrow(() => throwing.events.track('order_tapped', { pack: 'x' }));
});

test('a hook failure is reported once per hook and code per page load', () => {
    const seen = [];
    const { hooks } = loadHooks({ window: { PACK_BEACON: (n, p) => seen.push([n, p]) } });
    hooks.order.send(ORDER); hooks.order.send(ORDER); // no owner number: same failure twice
    assert.equal(seen.filter(([n]) => n === 'pack_hook_error').length, 1);
});
