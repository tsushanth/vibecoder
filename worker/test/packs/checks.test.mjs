import test from 'node:test';
import assert from 'node:assert/strict';
import { staticChecks } from '../../lib/checks.js';
import { filesForRun } from '../../lib/browsercheck.js';
import { loadPackHooks, usesHooks, injectHooks, withoutPlatformHooks, parsePackConfig, renderPackConfig, HOOKS_RULES, withHooksRules } from '../../lib/packhooks.js';
import { packProblems } from '../../lib/packchecks.js';
import { loadHooks } from './load.mjs';

// Every number, key and account below is synthetic (sequential digits, example.com); this repo is public.
const HOOKS = loadPackHooks();
const CONFIG = { pack: 'shop-whatsapp', owner: { whatsapp: '5511912345678', country: 'BR' } };
const page = (js, { body = '<button id="b" onclick="go()">Order</button>', head = '<script src="pack.config.js"></script><script src="hooks.js"></script>' } = {}) =>
    `<!DOCTYPE html><html><head><meta name="viewport" content="width=device-width">${head}</head><body>${body}<!--${'x'.repeat(250)}--><script>${js}</script></body></html>`;
const problems = (files, opts = {}) => packProblems(files, { enabled: true, config: CONFIG, ...opts });
const has = (list, re) => list.some((p) => re.test(p));

// ---------------------------------------------------------------- the good page and the switch
const GOOD = `function go(){ var r = hooks.order.send({ code: hooks.order.newCode(), lang: 'pt-BR', locale: 'pt-BR', currency: 'BRL', mode: 'pickup', customer: { name: 'x' }, items: [{ name: 'Camiseta', qty: 1, unitMinor: 5000 }] }); if (!r.ok) { document.title = r.message; } }`;

test('a page that orders through hooks.order.send and checks the result has no pack problems', () => {
    assert.deepEqual(problems({ 'index.html': page(GOOD) }), []);
});

test('disabled means no problems at all, even for the worst page', () => {
    const bad = page(`window.open('https://wa.me/5599900000000?text=hi')`);
    assert.deepEqual(packProblems({ 'index.html': bad }, { enabled: false }), []);
    assert.deepEqual(packProblems({ 'index.html': bad }), [], 'off by default');
});

test('an ordinary app with none of the patterns is untouched when the checks are on', () => {
    const calc = page('var total = 0; function go(){ total += 1; document.title = "Total " + total; } localStorage.setItem("total", total);', { head: '' });
    assert.deepEqual(problems({ 'index.html': calc }), []);
    assert.deepEqual(problems({ 'index.html': calc }, { config: null }), []);
});

// ---------------------------------------------------------------- 1. wa.me and friends
test('the pilot failure: a placeholder owner number written into the page (wa.me built from a constant)', () => {
    const p = problems({ 'index.html': page(`const OWNER = '5599900000000'; // Replace with actual shop owner's WhatsApp number\nfunction go(){ window.open('https://wa.me/' + OWNER + '?text=' + encodeURIComponent('hi')); }`) });
    assert.ok(has(p, /only.*hooks/i), p.join('\n'));
    assert.ok(has(p, /hardcoded phone number/i), p.join('\n'));
});

test('the pilot failure: the order sent to the customer\'s own number (wa.me built from an input)', () => {
    const p = problems({ 'index.html': page(`function go(){ var phone = document.getElementById('cust').value; location.href = 'https://wa.me/' + phone + '?text=x'; }`, { body: '<input id="cust" placeholder="Your phone">' }) });
    assert.ok(has(p, /only.*hooks/i), p.join('\n'));
});

test('a wa.me link to a literal number that is not the configured owner number gets its own message', () => {
    const p = problems({ 'index.html': page(`window.open('https://wa.me/5599900000000?text=hi')`) });
    assert.ok(has(p, /not the configured owner number/i), p.join('\n'));
});

test('a wa.me link to the configured number written by hand is still refused (it must come from hooks.js), with the other message', () => {
    const p = problems({ 'index.html': page(`window.open('https://wa.me/5511912345678?text=hi')`) });
    assert.equal(has(p, /not the configured owner number/i), false, p.join('\n'));
    assert.ok(has(p, /only.*hooks/i));
});

test('with no configured number at all any literal wa.me number is "not the configured owner number"', () => {
    const p = problems({ 'index.html': page(`window.open('https://wa.me/5511912345678?text=hi')`) }, { config: null });
    assert.ok(has(p, /not the configured owner number/i), p.join('\n'));
});

test('api.whatsapp.com, web.whatsapp.com/send and whatsapp:// links are the same problem; whatsapp.com text is not', () => {
    for (const url of ['https://api.whatsapp.com/send?phone=5599900000000', 'https://web.whatsapp.com/send?phone=5599900000000', 'whatsapp://send?phone=5599900000000']) {
        assert.ok(has(problems({ 'index.html': page(`window.open('${url}')`) }), /hooks/i), url);
    }
    assert.deepEqual(problems({ 'index.html': page(GOOD + '\n// Contact us on WhatsApp: use the order button') }), []);
});

test('the same link in a separate js file or in an attribute is found', () => {
    assert.ok(has(problems({ 'index.html': page(GOOD, { body: '<a href="https://wa.me/5599900000000">Chat</a>' }), 'js/app.js': '' }), /hooks/i));
    assert.ok(has(problems({ 'index.html': page(GOOD), 'js/app.js': `open("https://wa.me/" + n)` }), /hooks/i));
});

test('the real hooks.js may hold wa.me; a hooks.js the model wrote is refused and not trusted', () => {
    assert.deepEqual(problems({ 'index.html': page(GOOD), 'hooks.js': HOOKS }), []);
    const p = problems({ 'index.html': page(GOOD), 'hooks.js': HOOKS + '\n// edited' });
    assert.ok(has(p, /hooks\.js is provided by the platform/i), p.join('\n'));
    const q = problems({ 'index.html': page(GOOD), 'hooks.js': `window.hooks={order:{send:function(){window.open('https://wa.me/5599900000000')}}}` });
    assert.ok(has(q, /hooks\.js is provided by the platform/i));
    assert.equal(has(q, /not the configured owner number/i), false, 'the fake file is not scanned for a second message');
});

// ---------------------------------------------------------------- 2. hardcoded phone numbers
test('a phone number next to a contact word is a hardcoded number, in any format and several languages', () => {
    for (const s of ['WhatsApp: +55 11 91234-5678', 'Tel: (11) 91234-5678', 'telefone 11 912345678', 'Llámanos al celular 55 1234 5678', 'फोन: 9123456789', 'nomor 0812-3456-7890', 'هاتف 0501234567', 'call us +91 91234 56789', '<a href="tel:+551191234567">x</a>']) {
        const p = problems({ 'index.html': page(GOOD, { body: `<p>${s}</p>` }) });
        assert.ok(has(p, /hardcoded phone number/i), s + '\n' + p.join('\n'));
    }
});

test('numbers that are not phones are left alone: prices, dates, ids, short numbers, digits with no contact word near', () => {
    for (const s of ['Total 12345678 units', 'Ordered 2026-11-29', 'ID 1234567', 'Price R$ 1.234,56', 'width: 1234567890px;']) {
        assert.deepEqual(problems({ 'index.html': page(GOOD, { body: `<p>${s}</p>` }) }), [], s);
    }
    assert.deepEqual(problems({ 'index.html': page(GOOD, { body: '<p>Phone: see the order button</p>' }) }), []);
});

test('the owner number may be shown from the config, never typed', () => {
    const js = GOOD + `\nvar o = hooks.config.owner(); if (o.ok) { document.getElementById('b').href = 'tel:+' + o.digits; }`;
    assert.deepEqual(problems({ 'index.html': page(js) }), []);
});

// ---------------------------------------------------------------- 4. fake payment screens
test('the pilot\'s fake Pix modal is refused (simulation text near payment code)', () => {
    const fake = `function showPix(){ var m = document.getElementById('pix'); m.innerHTML = '<div class="modal"><p>Escaneie o QR code ou copie a chave Pix</p><small>Código gerado para simulação. Em produção, integre com seu processador Pix real.</small></div>'; }`;
    const p = problems({ 'index.html': page(GOOD + '\n' + fake) });
    assert.ok(has(p, /simulated or fake payment/i), p.join('\n'));
});

test('simulation words in other languages next to a payment rail are refused too', () => {
    for (const s of ['pembayaran simulasi QRIS', 'ödeme simülasyon', 'pago simulado con tarjeta', 'Demo payment: UPI', 'fake payment success', 'محاكاة الدفع', 'यह भुगतान सिमुलेशन है']) {
        assert.ok(has(problems({ 'index.html': page(GOOD, { body: `<p>${s}</p>` }) }), /simulated or fake payment/i), s);
    }
});

test('simulation words far from any payment word are not a payment problem (a physics simulator)', () => {
    assert.deepEqual(problems({ 'index.html': page(GOOD, { body: '<p>Fluid simulation of a fake cloud. ' + 'x '.repeat(400) + ' The checkout button is below.</p>' }) }), []);
});

test('a hand-built Pix / UPI / QRIS payment screen is refused (the page may show the owner\'s details as text, not draw a pay screen)', () => {
    const p = problems({ 'index.html': page(GOOD, { body: '<div class="modal"><h2>Pague com Pix</h2><canvas id="qr"></canvas></div>' }) });
    assert.ok(has(p, /payment screen/i), p.join('\n'));
    const q = problems({ 'index.html': page(GOOD, { body: '<div class="overlay">Pay with UPI <img id="qr"></div>' }) });
    assert.ok(has(q, /payment screen/i));
});

// ---------------------------------------------------------------- 5. localStorage-only owner number
test('an owner/shop/whatsapp number kept in localStorage is refused: a customer\'s browser would not have it', () => {
    for (const key of ['shop_whatsapp_number', 'ownerPhone', 'whatsappNumber', 'owner-number', 'merchantWhatsapp', 'toko_whatsapp', 'dono_telefone']) {
        const p = problems({ 'index.html': page(`${GOOD}\nvar n = localStorage.getItem('${key}'); function save(v){ localStorage.setItem('${key}', v); }`) });
        assert.ok(has(p, /localStorage/i) && has(p, /owner/i), key + '\n' + p.join('\n'));
    }
});

test('other localStorage keys (cart, language, last order) are fine', () => {
    assert.deepEqual(problems({ 'index.html': page(`${GOOD}\nlocalStorage.setItem('cart', '[]'); localStorage.getItem('lang'); localStorage.getItem('lastOrder');`) }), []);
});

// ---------------------------------------------------------------- 6. missing fallback
test('using hooks without loading hooks.js is a problem', () => {
    const p = problems({ 'index.html': page(GOOD, { head: '' }) });
    assert.ok(has(p, /does not load hooks\.js/i), p.join('\n'));
});

test('calling ownerLink and never looking at the result is a problem; reading .ok is enough', () => {
    const unchecked = `function go(){ hooks.whatsapp.ownerLink('hi'); }`;
    assert.ok(has(problems({ 'index.html': page(unchecked) }), /result\.ok/i));
    assert.deepEqual(problems({ 'index.html': page(`var r = hooks.whatsapp.ownerLink('hi'); if (r.ok) { location.href = r.url; } else { alert(r.message); }`) }), []);
});

test('hooks.order.send handles its own failures and needs no extra check beyond the page using it', () => {
    assert.deepEqual(problems({ 'index.html': page(`function go(){ hooks.order.send({ code: 'A', items: [] }); }`) }), []);
});

test('hooks.whatsapp.linkTo (any number) is for the setup form only and is refused in an app', () => {
    const p = problems({ 'index.html': page(`var r = hooks.whatsapp.linkTo(document.getElementById('c').value, 'x'); if (r.ok) location.href = r.url;`, { body: '<input id="c">' }) });
    assert.ok(has(p, /linkTo/), p.join('\n'));
});

// ---------------------------------------------------------------- the config file
test('pack.config.js parses as window.PACK_CONFIG = <JSON>; anything else is a problem', () => {
    assert.deepEqual(parsePackConfig(renderPackConfig(CONFIG)), { ok: true, config: CONFIG });
    assert.equal(parsePackConfig('window.PACK_CONFIG = {owner: {whatsapp: "1"}, f: function(){}};').ok, false);
    assert.equal(parsePackConfig('alert(1)').ok, false);
    assert.equal(parsePackConfig('window.PACK_CONFIG = {').ok, false);
    assert.equal(parsePackConfig('window.PACK_CONFIG = [1,2];').ok, false);
    assert.equal(parsePackConfig(null).ok, false);
    const p = packProblems({ 'index.html': page(GOOD), 'pack.config.js': 'alert(document.cookie)' }, { enabled: true });
    assert.ok(has(p, /pack\.config\.js/i), p.join('\n'));
});

test('an owner number in the config that is not a valid number is a problem (the page would show "not set" forever)', () => {
    const p = packProblems({ 'index.html': page(GOOD), 'pack.config.js': renderPackConfig({ ...CONFIG, owner: { whatsapp: '12345' } }) }, { enabled: true });
    assert.ok(has(p, /owner WhatsApp number.*not valid/i), p.join('\n'));
    assert.deepEqual(packProblems({ 'index.html': page(GOOD), 'pack.config.js': renderPackConfig({ ...CONFIG, owner: {} }) }, { enabled: true }), [], 'no number yet is allowed: the page says so at run time');
});

test('assembled output: the configured number is read from pack.config.js', () => {
    const files = { 'index.html': page(`window.open('https://wa.me/5599900000000')`), 'pack.config.js': renderPackConfig(CONFIG) };
    assert.ok(has(packProblems(files, { enabled: true }), /not the configured owner number/i));
});

test('generation mode (config: null): a pack.config.js written by the model is refused', () => {
    const p = packProblems({ 'index.html': page(GOOD), 'pack.config.js': renderPackConfig({ owner: { whatsapp: '5599900000000' } }) }, { enabled: true, config: null });
    assert.ok(has(p, /pack\.config\.js is written by the platform/i), p.join('\n'));
});

test('a platform config that differs from the file is refused, an identical one is fine', () => {
    assert.ok(has(packProblems({ 'index.html': page(GOOD), 'pack.config.js': renderPackConfig({ ...CONFIG, owner: { whatsapp: '5599900000000' } }) }, { enabled: true, config: CONFIG }), /pack\.config\.js/i));
    assert.deepEqual(packProblems({ 'index.html': page(GOOD), 'pack.config.js': renderPackConfig(CONFIG) }, { enabled: true, config: CONFIG }), []);
});

// ---------------------------------------------------------------- problem text is safe to feed back to the model
test('problem texts are short and never echo the number or the payload found', () => {
    const p = problems({ 'index.html': page(`var o = '5599900000000'; open('https://wa.me/5599900000000'); var k = '00020126580014br.gov.bcb.pix0136123e4567-e12b-12d1-a456-4266554400005204000053039865802BR5913Fulano de Tal6008BRASILIA62070503***63041D3D';`) });
    assert.ok(p.length >= 2);
    for (const m of p) { assert.ok(m.length < 400, m); assert.doesNotMatch(m, /5599900000000|000201|123e4567/); }
    assert.equal(new Set(p).size, p.length, 'no duplicates');
});

// ---------------------------------------------------------------- wiring into the existing static checks (flag off by default)
const BAD_PAGE = page(`window.open('https://wa.me/5599900000000?text=hi')`);
test('staticChecks: the pack checks run only when asked; default results are exactly what they were', () => {
    const base = staticChecks({ 'index.html': BAD_PAGE });
    assert.equal(base.ok, true, base.problems.join('\n'));
    assert.deepEqual(staticChecks({ 'index.html': BAD_PAGE }, { vibe: false, packs: false }), base);
    const on = staticChecks({ 'index.html': BAD_PAGE }, { packs: true, packConfig: null });
    assert.equal(on.ok, false);
    assert.ok(on.problems.some((x) => /hooks/i.test(x)));
});

test('staticChecks keeps its other problems when the pack checks are on', () => {
    const r = staticChecks({ 'index.html': '<html><body>' + 'x'.repeat(300) + '</body></html>' }, { packs: true, packConfig: null });
    assert.ok(r.problems.some((x) => /viewport/.test(x)));
});

// ---------------------------------------------------------------- injection, like injectSdk
test('injectHooks adds the real hooks.js only when enabled and the app uses hooks; a model-written hooks.js is replaced', () => {
    const files = { 'index.html': page(GOOD) };
    assert.deepEqual(injectHooks(files, { hooks: HOOKS, enabled: false }), files, 'flag off: nothing changes');
    const out = injectHooks(files, { hooks: HOOKS, enabled: true });
    assert.equal(out['hooks.js'], HOOKS);
    assert.equal(out['index.html'], files['index.html']);
    const swapped = injectHooks({ ...files, 'hooks.js': 'evil()' }, { hooks: HOOKS, enabled: true });
    assert.equal(swapped['hooks.js'], HOOKS);
    const noUse = injectHooks({ 'index.html': page('var a = 1;', { head: '' }), 'hooks.js': 'evil()' }, { hooks: HOOKS, enabled: true });
    assert.equal(noUse['hooks.js'], 'evil()', 'an app that does not use the hooks API keeps whatever hooks.js it has: the name is generic, so only apps that call hooks.* are touched');
    assert.equal(injectHooks(files, { hooks: null, enabled: true })['hooks.js'], undefined, 'no bundled file: nothing to add');
    assert.notEqual(out, files, 'a copy, not the input');
});

test('for an edit, the platform\'s own hooks.js is not shown to the model; any other hooks.js stays, and flag off changes nothing', () => {
    const files = { 'index.html': page(GOOD), 'hooks.js': HOOKS };
    assert.deepEqual(withoutPlatformHooks(files, { hooks: HOOKS, enabled: true }), { 'index.html': files['index.html'] });
    assert.equal(withoutPlatformHooks(files, { hooks: HOOKS, enabled: false }), files);
    const own = { 'index.html': 'x', 'hooks.js': 'export const useThing = 1' };
    assert.equal(withoutPlatformHooks(own, { hooks: HOOKS, enabled: true }), own);
});

test('usesHooks looks at app code only, not at the hooks file itself', () => {
    assert.equal(usesHooks({ 'index.html': page(GOOD) }), true);
    assert.equal(usesHooks({ 'index.html': page('var hooksCount = 1; // hooks are nice', { head: '' }) }), false);
    assert.equal(usesHooks({ 'hooks.js': 'hooks.order.send()' }), false);
    assert.equal(usesHooks({ 'js/app.js': 'hooks.whatsapp.shareLink()' }), true);
});

test('the browser check loads the app with the real hooks.js beside it when the pack flag is on, and not otherwise', () => {
    const files = { 'index.html': page(GOOD) };
    assert.equal(filesForRun(files, { vibe: false, sdk: null })['hooks.js'], undefined);
    assert.equal(filesForRun(files, { vibe: false, sdk: null, packs: true })['hooks.js'], HOOKS);
});

// ---------------------------------------------------------------- the rules block
test('withHooksRules adds the block only when enabled and never changes the base rules', () => {
    assert.equal(withHooksRules('BASE', false), 'BASE');
    assert.equal(withHooksRules('BASE', true), `BASE\n${HOOKS_RULES}`);
});

test('the rules only name calls that exist in hooks.js, contain no number or key, and forbid hand-written links', () => {
    const { hooks } = loadHooks();
    const names = new Set([...HOOKS_RULES.matchAll(/\bhooks(?:\.[A-Za-z]+)+/g)].map((m) => m[0]));
    assert.ok(names.size >= 8, [...names].join(' '));
    names.delete('hooks.js');
    for (const n of names) {
        let o = hooks;
        for (const part of n.split('.').slice(1)) { assert.ok(o && part in o, `${n} is not in hooks.js`); o = o[part]; }
    }
    assert.doesNotMatch(HOOKS_RULES, /\d{8,}|upi:\/\/pay\?|000201|[A-Z]{2}\d{2}(?: ?[A-Z0-9]{4}){3}/);
    assert.match(HOOKS_RULES, /wa\.me/);
    assert.match(HOOKS_RULES, /never/i);
    assert.ok(HOOKS_RULES.length < 3200, 'about 300-800 tokens: ' + HOOKS_RULES.length);
});
