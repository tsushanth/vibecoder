import test from 'node:test';
import assert from 'node:assert/strict';
import { staticChecks } from '../../lib/checks.js';
import { filesForRun } from '../../lib/browsercheck.js';
import { loadPackHooks, usesHooks, injectHooks, splitPlatformFiles, packFlagOn, parsePackConfig, renderPackConfig, HOOKS_RULES, withHooksRules } from '../../lib/packhooks.js';
import { packProblems } from '../../lib/packchecks.js';
import { loadHooks } from './load.mjs';
import { phoneInfo } from '../../lib/packhooks.js';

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
    for (const s of ['WhatsApp: +55 11 91234-5678', 'Tel: (11) 91234-5678', 'telefone 11 912345678', 'Llámanos al celular 55 1234 5678', 'फोन: 9123456789', 'nomor hp 0812-3456-7890', 'هاتف 0501234567', 'phone: +91 91234 56789', '<a href="tel:+551191234567">x</a>']) {
        const p = problems({ 'index.html': page(GOOD, { body: `<p>${s}</p>` }) }, { config: null });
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

// ================================================================ review fixes
const D = (...cps) => cps.map((c) => String.fromCharCode(c)).join('');

// ---------------------------------------------------------------- (a) only shop-like apps are checked
test('apps that are not shops are untouched with the flag on: loan simulator, hotline, price near HP, .call() near a timestamp', () => {
    const none = { head: '' };
    const apps = {
        'loan simulator': page('var x = 1;', { ...none, body: '<h1>Simulação de pagamento do financiamento</h1><p>Parcela: R$ 1.234,56</p>' }),
        'fake headline': page('var x = 1;', { ...none, body: '<div class="card">Spot the fake headline</div>' }),
        'hotline': page('var x = 1;', { ...none, body: '<p>In a crisis call 988 or 1-800-273-8255. Phone: 1-800-273-8255</p>' }),
        'product id near contact': page('var x = 1;', { ...none, body: '<p>Producto 123456789 contacto</p>' }),
        'rupiah price near HP': page('var x = 1;', { ...none, body: '<p>HP Samsung A15 Rp 12.999.000</p><p>Mobile case 1.299.000.000</p>' }),
        'call with a timestamp': page('fn.call(this, 1700000000000);', none),
    };
    for (const [name, html] of Object.entries(apps)) {
        assert.deepEqual(packProblems({ 'index.html': html }, { enabled: true, config: null }), [], name);
        const r = staticChecks({ 'index.html': html }, { packs: true, packConfig: null });
        assert.equal(r.ok, true, name + r.problems.join(' | '));
    }
});

test('inside a shop the same texts are still not a phone number or a fake payment: prices, product ids, customer keys', () => {
    const shop = (body, js = GOOD) => page(js, { body });
    for (const body of ['<p>HP Samsung A15 Rp 12.999.000</p>', '<p>Mobile case 1.299.000.000</p>', '<p>Producto 123456789 contacto</p>', '<p>Rp 12.999.000 hp</p>', '<p>$1,299,000,000 whatsapp</p>']) {
        assert.deepEqual(problems({ 'index.html': shop(body) }), [], body);
    }
    assert.deepEqual(problems({ 'index.html': page(`${GOOD}\nlocalStorage.setItem('customerWhatsapp', v); localStorage.getItem('myPhone');`) }), []);
    assert.deepEqual(problems({ 'index.html': page(GOOD + '\nvar t = fn.call(this, 1700000000000);') }), []);
});

test('a shop is recognised by hooks.*, PACK_CONFIG or a WhatsApp link, and then the checks apply', () => {
    const viaConfig = page('var c = 1;', { head: '', body: '<p>Fale conosco: (11) 91234-5678</p>' }) + '<script>var x = window.PACK_CONFIG;</script>';
    assert.ok(has(problems({ 'index.html': viaConfig }, { config: null }), /hardcoded phone number/));
    const viaLink = page(`open('https://wa.me/')`, { head: '', body: '<p>Pagamento simulado via Pix</p>' });
    assert.ok(has(problems({ 'index.html': viaLink }), /simulated or fake payment/));
});

// ---------------------------------------------------------------- (b) bypasses
test('wa.me built by string concatenation, wa.link, api.whatsapp.com and an Android intent are refused', () => {
    for (const js of [`open('https://wa' + '.me/' + n)`, `open("https://wa" + ".me/" + n)`, `open('https://api.what' + 'sapp.com/send?phone=' + n)`, `open('https://wa.link/abc')`, `open('intent://send/#Intent;scheme=smsto;package=com.whatsapp;end')`, 'open(`https://wa.me/${n}`)']) {
        assert.ok(has(problems({ 'index.html': page(js) }), /hooks/), js);
    }
});

test('the same link in .jsx, .ts, .tsx and .json files is found', () => {
    for (const f of ['src/App.jsx', 'src/shop.ts', 'src/Shop.tsx', 'data/links.json', 'src/app.cjs']) {
        assert.ok(has(problems({ 'index.html': page(GOOD), [f]: `export const u = 'https://wa.me/' + n;` }), /hooks/), f);
    }
});

test('the app may not read, write or replace the platform config or the hooks', () => {
    for (const js of [`window.PACK_CONFIG = { owner: { whatsapp: document.getElementById('n').value } };`, `PACK_CONFIG.owner.whatsapp = v;`, `window['PACK_CONFIG'] = {};`, `var o = window.PACK_CONFIG.owner;`, `hooks.config.owner = function(){ return { ok: true, digits: n }; };`, `hooks.order = { send: function(){} };`, `Object.assign(hooks.config, { owner: f });`, `hooks = {};`]) {
        assert.ok(has(problems({ 'index.html': page(GOOD + '\n' + js) }), /PACK_CONFIG|replace.*hooks/i), js);
    }
    assert.deepEqual(problems({ 'index.html': page(GOOD + '\nif (hooks.order.send === 1) {}') }), [], 'comparing is fine');
});

test('the owner number kept in storage is found through a constant key, an alias, session storage, a JSON blob or a cookie', () => {
    for (const js of [
        `const K = 'ownerPhone'; localStorage.setItem(K, v);`,
        `var KEY = "shop_whatsapp"; var n = localStorage.getItem(KEY);`,
        `sessionStorage.setItem('ownerPhone', v);`,
        `var ls = window.localStorage; ls.setItem('ownerWhatsapp', v);`,
        `localStorage.setItem('settings', JSON.stringify({ ownerPhone: v }));`,
        `document.cookie = 'ownerWhatsapp=' + v;`,
        `localStorage['shopPhone'] = v;`,
        `localStorage.ownerPhone = v;`,
    ]) assert.ok(has(problems({ 'index.html': page(GOOD + '\n' + js) }), /must not be stored in or read from/), js);
});

test('a fake "payment approved" message, a pix modal with a pasted code and a card form are refused in a shop', () => {
    for (const body of ['<p id="s">Pagamento via Pix aprovado!</p>', '<p>Payment successful, thank you</p>', '<p>Pago exitoso</p>', '<p>Pembayaran berhasil</p>', '<input name="card_number" placeholder="Card number">', '<input autocomplete="cc-number">', '<input id="cvv">']) {
        assert.ok(has(problems({ 'index.html': page(GOOD, { body }) }), /payment/i), body);
    }
    assert.ok(has(problems({ 'index.html': page(GOOD + `\nsetTimeout(function(){ alert('Pagamento via Pix aprovado!'); }, 500);`) }), /simulated or fake payment/));
    assert.deepEqual(problems({ 'index.html': page(GOOD + '\nvibe.pay.checkout({ item: "a" }); // ?vibe_pay=success', { body: '<p>Payment successful</p>' }) }), [], 'the Stripe thank-you page is not fake');
});

test('a phone number is found with no contact word when it is written like one, and with Arabic-Indic digits next to a contact word', () => {
    for (const body of ['<p>Fale conosco: (11) 91234-5678</p>', '<p>+55 11 91234-5678</p>', '<p>واتساب ' + D(0x660, 0x665, 0x660, 0x661, 0x662, 0x663, 0x664, 0x665, 0x666, 0x667) + '</p>', '<p>फोन ' + D(0x96f, 0x966, 0x967, 0x968, 0x969, 0x96a, 0x96b, 0x96c, 0x96d, 0x96e) + '</p>']) {
        assert.ok(has(problems({ 'index.html': page(GOOD, { body }) }, { config: null }), /hardcoded phone number/), body);
    }
});

test('the fallback check needs the result of ownerLink/shareLink to be read, not just any .ok in the app', () => {
    const unrelated = `var res = {}; if (res.ok) {} hooks.whatsapp.ownerLink('hi');`;
    assert.ok(has(problems({ 'index.html': page(unrelated) }), /result\.ok/));
    assert.ok(has(problems({ 'index.html': page(`var r = hooks.whatsapp.ownerLink('hi'); var other = { ok: 1 }; if (other.ok) location.href = r.url;`) }), /result\.ok/));
    assert.ok(has(problems({ 'index.html': page(`location.href = hooks.whatsapp.shareLink('x').url;`) }), /result\.ok/));
    assert.ok(has(problems({ 'index.html': page(`hooks.whatsapp.ownerLink('x').then(function(){});`) }), /result\.ok/));
    for (const ok of [`var r = hooks.whatsapp.ownerLink('hi'); if (r.ok) { location.href = r.url; }`, `if (hooks.whatsapp.shareLink('x').ok) {}`, `let link = hooks.whatsapp.shareLink('x'); if (!link.ok) alert(link.message);`]) assert.deepEqual(problems({ 'index.html': page(ok) }), [], ok);
});

test('linkTo is refused under any spelling (and no longer exists in hooks.js)', () => {
    for (const js of [`hooks.whatsapp['linkTo'](n, 'x');`, `var { linkTo } = hooks.whatsapp; linkTo(n, 'x');`, `var wa = hooks.whatsapp; wa.linkTo(n, 'x');`, `hooks.whatsapp["link" + "To"](n)`]) {
        assert.ok(has(problems({ 'index.html': page(js) }), /linkTo|any number/), js);
    }
});

// ---------------------------------------------------------------- (c) edits
test('an edit of a project that has pack.config.js and a platform hooks.js (any version) is checked against that config and passes', () => {
    const oldHooks = HOOKS.replace('hooks.js - deterministic order', 'hooks.js - deterministic order') + '\n/* an older build of the platform file */';
    const existing = { 'index.html': page(GOOD), 'pack.config.js': renderPackConfig(CONFIG), 'hooks.js': oldHooks };
    const split = splitPlatformFiles(existing, { enabled: true });
    assert.deepEqual(Object.keys(split.files), ['index.html']);
    assert.deepEqual(split.config, CONFIG);
    const edited = { ...split.files, 'index.html': page(GOOD + '\n// tweak') };
    assert.deepEqual(packProblems(edited, { enabled: true, config: split.config }), []);
    const bad = { ...split.files, 'index.html': page(`window.open('https://wa.me/5599900000000')`) };
    assert.ok(has(packProblems(bad, { enabled: true, config: split.config }), /not the configured owner number/));
});

test('only platform-owned files are split off: a different hooks.js stays, an unparsable pack.config.js is dropped with no config, flag off changes nothing', () => {
    const own = { 'index.html': 'x', 'hooks.js': 'export const useThing = 1' };
    assert.equal(splitPlatformFiles(own, { enabled: true }).files, own);
    const broken = splitPlatformFiles({ 'index.html': 'x', 'pack.config.js': 'alert(1)' }, { enabled: true });
    assert.deepEqual(Object.keys(broken.files), ['index.html']); assert.equal(broken.config, undefined);
    const files = { 'index.html': 'x', 'pack.config.js': renderPackConfig(CONFIG), 'hooks.js': HOOKS };
    assert.equal(splitPlatformFiles(files, { enabled: false }).files, files);
});

// ---------------------------------------------------------------- (f) the server flag
test('the flag is on only for exactly "true" and only when hooks.js is available', () => {
    assert.equal(packFlagOn({ PACK_HOOKS_ENABLED: 'true' }, HOOKS), true);
    for (const v of [undefined, '', 'false', 'TRUE', 'True', '1', 'yes', ' true', 'true ', 'on']) assert.equal(packFlagOn({ PACK_HOOKS_ENABLED: v }, HOOKS), false, String(v));
    assert.equal(packFlagOn({ PACK_HOOKS_ENABLED: 'true' }, null), false);
    assert.equal(packFlagOn({}, HOOKS), false);
});

test('server.js takes its flag from packFlagOn(process.env, ...) and has no other way to turn the hooks on', async () => {
    const { readFileSync } = await import('node:fs');
    const src = readFileSync(new URL('../../server.js', import.meta.url), 'utf8');
    assert.match(src, /const PACK_ON = packFlagOn\(process\.env, PACK_HOOKS\);/);
    assert.equal((src.match(/PACK_HOOKS_ENABLED/g) || []).length <= 1, true);
    for (const use of [/withHooksRules\([^)]*\), PACK_ON\)/, /packs: PACK_ON/, /enabled: PACK_ON/]) assert.match(src, use);
});

// ================================================================ round 2
// the standard WhatsApp glyph (public simple-icons path data): dots, dashes and spaces between digits look like a long number
const WA_PATH = 'M17.472 14.382c-.297-.149-1.758-.867-2.03-.967-.272-.099-.47-.149-.669.149-.198.297-.767.966-.94 1.164-.173.199-.347.223-.644.075-.297-.15-1.255-.463-2.39-1.475-.883-.788-1.48-1.761-1.653-2.059-.173-.297-.018-.458.13-.606.134-.133.298-.347.446-.52.149-.174.198-.298.298-.497.099-.198.05-.371-.025-.52-.075-.149-.669-1.612-.916-2.207-.242-.579-.487-.5-.669-.51-.173-.008-.371-.01-.57-.01-.198 0-.52.074-.792.372-.272.297-1.04 1.016-1.04 2.479 0 1.462 1.065 2.875 1.213 3.074.149.198 2.096 3.2 5.077 4.487.709.306 1.262.489 1.694.625.712.227 1.36.195 1.871.118.571-.085 1.758-.719 2.006-1.413.248-.694.248-1.289.173-1.413-.074-.124-.272-.198-.57-.347m-5.421 7.403h-.004a9.87 9.87 0 01-5.031-1.378l-.361-.214-3.741.982.998-3.648-.235-.374a9.86 9.86 0 01-1.51-5.26c.001-5.45 4.436-9.884 9.888-9.884 2.64 0 5.122 1.03 6.988 2.898a9.825 9.825 0 012.893 6.994c-.003 5.45-4.437 9.884-9.885 9.884m8.413-18.297A11.815 11.815 0 0012.05 0C5.495 0 .16 5.335.157 11.892c0 2.096.547 4.142 1.588 5.945L.057 24l6.305-1.654a11.882 11.882 0 005.683 1.448h.005c6.554 0 11.89-5.335 11.893-11.893a11.821 11.821 0 00-3.48-8.413z';
const WA_SVG = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" width="20" height="20"><path fill="#25D366" d="${WA_PATH}"/></svg>`;

test('R2-1: a WhatsApp button with the standard inline SVG icon is not a phone number (shop, footer link, separate .svg file, JS string)', () => {
    const shop = page(GOOD, { body: `<button id="b" onclick="go()">${WA_SVG} Pedir por WhatsApp</button>` });
    assert.deepEqual(problems({ 'index.html': shop }), []);
    const footer = page('var a = 1;', { head: '', body: `<footer><a href="https://chat.whatsapp.com/abc">${WA_SVG} WhatsApp group</a></footer>` });
    assert.deepEqual(problems({ 'index.html': footer }, { config: null }), []);
    assert.deepEqual(problems({ 'index.html': shop, 'icons/whatsapp.svg': WA_SVG + ' WhatsApp' }), []);
    assert.deepEqual(problems({ 'index.html': page(GOOD + `\nvar ICON = '${WA_PATH}'; // WhatsApp icon`) }), []);
    assert.deepEqual(problems({ 'index.html': page(GOOD, { body: `<svg><polygon points="12.5 20.123 30.25 41.5 99.1 88.77 1.2 3.4"/></svg><p>WhatsApp</p><img src="data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg=="> WhatsApp` }) }), []);
});

test('R2-1: a real number written next to the icon is still found', () => {
    assert.ok(has(problems({ 'index.html': page(GOOD, { body: `${WA_SVG}<p>WhatsApp: +55 11 98765-4321</p>` }) }), /hardcoded phone number/));
});

test('R2-3: a phone-shaped number that is not the configured owner number is flagged in text and in code, prices and ids are not', () => {
    for (const body of ['<p>Ligue: 11 98765-4321</p>', '<p>Call us: 555-123-4567</p>', '<p>Contacto: 55 1234 5678</p>', '<p>Hubungi 0812-3456-7890</p>', '<p>Telefon 0532 123 45 67</p>']) {
        assert.ok(has(problems({ 'index.html': page(GOOD, { body }) }), /hardcoded phone number/), body);
    }
    assert.ok(has(problems({ 'index.html': page(GOOD + `\nconst OWNER = '5599900000000';`) }), /hardcoded phone number/), 'a bare const holding a country-code number');
    assert.ok(has(problems({ 'index.html': page(GOOD + `\nvar tel = "0812345678901";`) }), /hardcoded phone number/));
    assert.ok(has(problems({ 'index.html': page(GOOD, { body: '<p>0501234567 phone</p>' }) }), /hardcoded phone number/), 'ten plain digits next to a contact word');
    for (const body of ['<p>EAN 4006381333931</p>', '<p>Price 12345678</p>', '<p>Order 1700000000000</p>', '<p>R$ 1 234 567</p>', '<p>Pedido 2026-11-29</p>', '<p>Card 4111 1111 1111 1111</p>', '<p>SKU 123-456-789</p>', '<p>1.299.000.000</p>', '<p>v 1.2.3</p>']) {
        assert.deepEqual(problems({ 'index.html': page(GOOD, { body }) }), [], body);
    }
    assert.deepEqual(problems({ 'index.html': page(GOOD + `\nvar id = '4006381333931'; var t = 1700000000000; var ean = "8710398503076";`) }), []);
});

test('R2-3: the configured owner number may be shown as text; any other number may not', () => {
    assert.deepEqual(problems({ 'index.html': page(GOOD, { body: '<p>WhatsApp: +55 11 91234-5678</p>' }) }), [], 'the configured number');
    assert.ok(has(problems({ 'index.html': page(GOOD, { body: '<p>WhatsApp: +55 11 98765-4321</p>' }) }), /hardcoded phone number/));
});

test('R2-4: an EAN, an order id or a price within 60 characters of "WhatsApp" is not a phone number', () => {
    for (const body of ['<p>WhatsApp order 4006381333931</p>', '<p>Order 12345678 on WhatsApp</p>', '<p>WhatsApp 1700000000000</p>', '<p>SKU 4006381333931 WhatsApp</p>']) assert.deepEqual(problems({ 'index.html': page(GOOD, { body }) }), [], body);
});

test('R2-4: a plain share link with no recipient is fine in any app; a link with a recipient or a built one is not', () => {
    const recipe = (js) => page(js, { head: '', body: '<footer>Share on WhatsApp</footer>' });
    for (const js of [`open('https://wa.me/?text=' + encodeURIComponent(t));`, `open('https://wa.me?text=hi')`, `open('https://api.whatsapp.com/send?text=hi')`, `open('whatsapp://send?text=hi')`]) {
        assert.deepEqual(problems({ 'index.html': recipe(js) }, { config: null }), [], js);
    }
    for (const js of [`open('https://wa.me/' + phone + '?text=hi')`, `open('https://wa.me/5599900000000?text=hi')`, 'open(`https://wa.me/${n}?text=x`)', `open('https://api.whatsapp.com/send?phone=' + n)`, `open('https://wa.me/message/ABCDEF')`]) {
        assert.ok(has(problems({ 'index.html': recipe(js) }, { config: null }), /hooks/), js);
    }
    const r = staticChecks({ 'index.html': recipe(`open('https://wa.me/?text=hi')`) }, { packs: true, packConfig: null });
    assert.equal(r.ok, true, r.problems.join('|'));
});

test('R2-4: a loan simulator that names Pix or UPI as a payment method is not a fake payment screen; a shop with a simulated payment still is', () => {
    const loan = page('var x = 1;', { head: '', body: '<h1>Simulação de pagamento do financiamento</h1><p>Aceitamos Pix e UPI. Parcela: R$ 1.234,56</p>' });
    assert.deepEqual(problems({ 'index.html': loan }, { config: null }), []);
    const shop = page(GOOD, { body: '<h1>Simulação de pagamento</h1><p>Pix</p>' });
    assert.ok(has(problems({ 'index.html': shop }), /simulated or fake payment/));
    const fakeModal = page('var x = 1;', { head: '', body: '<div class="modal">Escaneie o QR code ou copie a chave Pix. Código gerado para simulação.</div>' });
    assert.ok(has(problems({ 'index.html': fakeModal }, { config: null }), /payment screen/), 'the pilot fake Pix modal is still caught without any WhatsApp signal');
});

test('phoneInfo reports whether a digit string is a valid number with a known country code', () => {
    assert.equal(phoneInfo('+5599900000000').country, 'BR');
    assert.equal(phoneInfo('+4006381333931'), null, 'an EAN-13 is not a number with a known country code');
    assert.equal(phoneInfo('+1700000000000'), null);
    assert.equal(phoneInfo('abc'), null);
});

// ================================================================ round 3
test('R3-A: a link that looks like a share link but is given a recipient later is refused', () => {
    const recipe = (js) => page(js, { head: '', body: '<footer>Share on WhatsApp</footer>' });
    for (const js of [
        `window.open('https://wa.me/?text=' + encodeURIComponent(t) + '&phone=' + n)`,
        'window.open(`https://wa.me/?text=${encodeURIComponent(t)}&phone=${n}`)',
        `var u = 'https://api.whatsapp.com/send?text=' + t; u += '&phone=' + n; window.open(u)`,
        `var u = new URL('https://wa.me/?text=hi'); u.searchParams.set('phone', n); window.open(u.href)`,
        `var u = new URL('https://wa.me/?text=hi'); u.searchParams.append("phone", n);`,
        `window.open('https://api.whatsapp.com/send?text=hi&phone=5599900000000')`,
        `window.open('https://api.whatsapp.com/send?phone=5599900000000&text=hi')`,
        `var q = { text: t, phone: n }; window.open('https://wa.me/?' + new URLSearchParams(q))`,
    ]) assert.ok(has(problems({ 'index.html': recipe(js) }, { config: null }), /hooks/), js);
    assert.deepEqual(problems({ 'index.html': recipe(`window.open('https://wa.me/?text=' + encodeURIComponent(t));`) }, { config: null }), []);
});

test('R3-B: the app may not touch the country table, window.hooks by any spelling, or anything inside hooks.*', () => {
    for (const js of [
        `hooks.phone.COUNTRIES.MX.cc = '995';`,
        `var c = hooks.phone.COUNTRIES; c.MX.cc = '995';`,
        `window['hooks'] = {};`,
        `window.hooks = { order: {} };`,
        `Object.defineProperty(window, 'hooks', { value: {} });`,
        `Object.defineProperty(globalThis, "hooks", { get: f });`,
        `hooks.phone.COUNTRIES.MX.shapes[0].len = 3;`,
        `delete window.hooks;`,
        `hooks.i18n.LANGS.push('xx');`,
    ]) assert.ok(has(problems({ 'index.html': page(GOOD + '\n' + js) }), /country table|replace or change hooks/), js);
    assert.ok(has(problems({ 'index.html': page(GOOD + '\nvar n = Object.keys(hooks.phone.COUNTRIES).length;') }), /country table/), 'even reading it is not the app\'s business');
});

const ean13 = (first12) => { let sum = 0; for (let i = 0; i < 12; i++) sum += Number(first12[i]) * (i % 2 ? 3 : 1); return first12 + String((10 - (sum % 10)) % 10); };

test('R3-C: barcodes, ids, dates and prices near "WhatsApp" are not phone numbers', () => {
    const shop = (body) => problems({ 'index.html': page(GOOD, { body }) });
    for (const code of ['628123456789', '629123456789', '622123456789', '550123456789', '559123456789']) {
        const e = ean13(code);
        assert.deepEqual(shop(`<p>EAN ${e}</p>`), [], e);
        assert.deepEqual(shop(`<p>WhatsApp ${e}</p>`), [], 'near the word: ' + e);
    }
    for (const body of ['<p>WhatsApp order 5500000012345</p>', '<p>WhatsApp 2026-11-29 10:30</p>', '<p>29-11-2026 10:30 WhatsApp</p>', '<p>ORD-1234567890 WhatsApp</p>', '<p>CPF 123.456.789-09 WhatsApp</p>', '<p>WhatsApp 1700000000</p>', '<p>WhatsApp price 1299000000</p>', '<p>WhatsApp 0.12345678</p>', '<p>WhatsApp 1 234 567 890</p>', '<p>sku5511912345678 whatsapp</p>']) {
        assert.deepEqual(shop(body), [], body);
    }
    for (const body of ['<p>Tel: 5551234567</p>', '<p>WhatsApp 3001234567</p>', '<p>फोन: 9123456789</p>']) assert.ok(has(shop(body), /hardcoded phone number/), body);
    assert.deepEqual(shop('<p>WhatsApp is how we take orders; the price list is below. Reference 5551234567</p>'), [], 'a plain number far from the word');
    assert.ok(has(problems({ 'index.html': page(GOOD + `\nconst OWNER = '5599900000000';`) }), /hardcoded phone number/), 'a real-looking country-code number is still found');
});

test('R3-C: a non-shop app that says "Share on WhatsApp" is not rejected for grouped figures', () => {
    for (const body of ['<p>Share on WhatsApp. Total 1 234 567 890</p>', '<p>Share on WhatsApp 2 345 678 901</p>', '<p>Share on WhatsApp 7 900 000 000</p>']) {
        const r = staticChecks({ 'index.html': page(`open('https://wa.me/?text=hi')`, { head: '', body }) }, { packs: true, packConfig: null });
        assert.equal(r.ok, true, body + r.problems.join('|'));
    }
});

test('R3-D: numbers are not hidden by the graphics strip: JS variables named d/path, svg text, svg files, strings that only start with M', () => {
    const num = '+55 11 98765-4321';
    for (const js of [`var d = '${num}';`, `var path = 'Ligue ${num}';`, `var s = 'M 55 1234 5678 and more text';`, `var points = "${num}";`]) assert.ok(has(problems({ 'index.html': page(GOOD + '\n' + js) }, { config: null }), /hardcoded phone number/), js);
    assert.ok(has(problems({ 'index.html': page(GOOD, { body: `<svg viewBox="0 0 10 10"><text>WhatsApp ${num}</text></svg>` }) }, { config: null }), /hardcoded phone number/));
    assert.ok(has(problems({ 'index.html': page(GOOD), 'img/badge.svg': `<svg xmlns="http://www.w3.org/2000/svg"><title>Contact</title><text x="1" y="2">${num}</text></svg>` }, { config: null }), /hardcoded phone number/));
});

test('R3-D: path data is still ignored wherever it is: a bare path tag, an svg block with odd attributes, a path-like JS string', () => {
    assert.deepEqual(problems({ 'index.html': page(GOOD, { body: `<path d="${WA_PATH}"/> WhatsApp` }) }), [], 'a path tag outside any svg element');
    assert.deepEqual(problems({ 'index.html': page(GOOD, { body: `<svg><animate values="55 1234 5678"/><path d="${WA_PATH}"/></svg> WhatsApp` }) }, { config: null }), [], 'inside an svg block');
    assert.deepEqual(problems({ 'index.html': page(GOOD + `\nvar p = '${WA_PATH}'; // WhatsApp`) }), []);
});

test('R3-D: many candidates and unclosed svg tags do not stall the check', () => {
    const many = Array.from({ length: 20000 }, (_, i) => `60${String(i).padStart(11, '0')}`).join(' ');
    let t0 = Date.now();
    problems({ 'index.html': page(GOOD, { body: `<p>WhatsApp ${many}</p>` }) });
    assert.ok(Date.now() - t0 < 4000, 'candidates: ' + (Date.now() - t0) + ' ms');
    t0 = Date.now();
    problems({ 'index.html': page(GOOD, { body: '<svg>'.repeat(20000) + ' WhatsApp' }) });
    assert.ok(Date.now() - t0 < 1500, 'unclosed svg: ' + (Date.now() - t0) + ' ms');
});

test('surviving mutants: a non-shop app may hold any numbers; a prefix letter or a decimal point means it is not a number of its own', () => {
    const plainApp = page('var x = 1;', { head: '', body: '<p>+52 55 1234 5678 and (11) 91234-5678 and 5512345678 and Tel: 5551234567</p>' });
    assert.deepEqual(problems({ 'index.html': plainApp }, { config: null }), []);
    assert.equal(staticChecks({ 'index.html': plainApp }, { packs: true, packConfig: null }).ok, true);
});

test('phoneInfo returns the warnings and is cheap: 5,000 lookups under two seconds', () => {
    assert.deepEqual(phoneInfo('+5599900000000').warnings, []);
    assert.ok(phoneInfo('+5500000012345') === null || phoneInfo('+5500000012345').warnings.includes('not_mobile_pattern'));
    const t0 = Date.now();
    for (let i = 0; i < 5000; i++) phoneInfo('+55' + String(10000000000 + i));
    assert.ok(Date.now() - t0 < 2000, String(Date.now() - t0));
});
