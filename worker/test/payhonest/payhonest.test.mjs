// Honest payments (lib/payhonest.js, lib/sdkflags.js): rules, finding ids, the flag, and the SDK cut-back. No network, no model, no browser.
// Every number, key and account in here is synthetic or a published documentation example (this repo is public).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { staticChecks } from '../../lib/checks.js';
import { payHonestProblems, paymentIdentifiers, PAY_HONEST_FINDINGS, PAY_HONEST_RULES, withPayHonestRules, MAX_FILE } from '../../lib/payhonest.js';
import { withSdkFlags, flagOn, AUTH_CODE_RULES, withAuthCodeRules } from '../../lib/sdkflags.js';
import { installFake } from '../../lib/vibeFake.js';

const SDK = fs.readFileSync(fileURLToPath(new URL('../../assets/vibe.js', import.meta.url)), 'utf8');
const page = (body, js = '') => `<!DOCTYPE html><html><head><meta name="viewport" content="width=device-width"><script src="vibe.js"></script></head><body>${body}<!--${'x'.repeat(250)}--><script>${js}</script></body></html>`;
const on = (files, knownText = '') => payHonestProblems(files, { enabled: true, knownText });
const ids = (list) => list.map((p) => /^\[(PH\d\d)\]/.exec(p)?.[1]);
const has = (list, id) => ids(list).includes(id);

const INSTRUCTIONS = '<section data-pay-instructions><h2>Como pagar</h2><p>Metodo: Pix</p><p data-pay-proof>Pague primeiro e depois envie o comprovante (captura de tela) para a loja no WhatsApp. O pedido fica aguardando pagamento ate a loja confirmar.</p></section>';
const IBAN = 'GB82 WEST 1234 5698 7654 32'; // the example IBAN from the registry documentation
const CLABE = '012345678901234568'; // synthetic, valid check digit

// ---------------------------------------------------------------- the switch and byte-identical behaviour
test('flag off: no problems from any page, staticChecks is unchanged, the rules are unchanged', () => {
    const worst = { 'index.html': page('<input name="cardnumber"><p>Pagamento aprovado via Pix</p>', 'setTimeout(function(){ paid = true; alert("pagamento aprovado"); }, 2000); Math.random() > 0.5; QRCode(el, "000201")') };
    assert.deepEqual(payHonestProblems(worst, { enabled: false }), []);
    assert.deepEqual(payHonestProblems(worst), []);
    assert.deepEqual(staticChecks(worst).problems, staticChecks(worst, { payHonest: false, payKnownText: 'x' }).problems);
    assert.equal(withPayHonestRules('RULES', false), 'RULES');
    assert.equal(withAuthCodeRules('RULES', false), 'RULES');
    assert.equal(withPayHonestRules('RULES', true), `RULES\n${PAY_HONEST_RULES}`);
});

test('the flag is exactly "true"', () => {
    for (const [v, want] of [['true', true], ['1', false], ['TRUE', false], [' true', false], ['', false], [undefined, false]]) assert.equal(flagOn({ X: v }, 'X'), want, String(v));
    assert.equal(flagOn(undefined, 'X'), false);
});

test('SDK flags: with both off the SDK is byte-identical to the one before these blocks existed; each flag adds only its own block', () => {
    const before = '10e9a9f331407a40e25e25c37ae5fd46003ce3f9c3c1e72ce3b61df9adf3aa5a'; // sha256 of worker/assets/vibe.js on main before this change
    const sha = (s) => crypto.createHash('sha256').update(s).digest('hex');
    assert.equal(sha(withSdkFlags(SDK, {})), before);
    assert.equal(sha(withSdkFlags(SDK)), before);
    const payOnly = withSdkFlags(SDK, { payConfirm: true });
    assert.match(payOnly, /vibe\.pay\.confirm/); assert.doesNotMatch(payOnly, /requestCode/);
    const codeOnly = withSdkFlags(SDK, { authCode: true });
    assert.match(codeOnly, /requestCode/); assert.doesNotMatch(codeOnly, /payConfirm/);
    assert.equal(withSdkFlags(SDK, { payConfirm: true, authCode: true }), SDK);
    assert.equal(withSdkFlags(undefined, {}), undefined);
});

// ---------------------------------------------------------------- good pages
test('the instructions page the rules ask for has no problems', () => {
    const good = page(`<h1>Camisetas</h1><p>Pague com Pix</p>${INSTRUCTIONS}<p data-pay-detail>Chave: 0123456</p>`);
    assert.deepEqual(on({ 'index.html': good }, 'minha chave pix 0123456'), []);
});

test('a Stripe page that confirms before it thanks has no problems; a payment promise is not a claim', () => {
    const js = `var q = new URLSearchParams(location.search); if (q.get('vibe_pay') === 'success') { vibe.pay.confirm().then(function (r) { if (r.paid) show('Payment successful, thank you'); else show('We are confirming your payment'); }); }`;
    assert.deepEqual(on({ 'index.html': page('<button onclick="vibe.pay.checkout({item:\'pro\'})">Buy</button>', js) }), []);
    const promise = page(`<p>Your payment will be confirmed once we receive the proof.</p><p>Pagamento sera confirmado apos o comprovante</p>${INSTRUCTIONS}`);
    assert.deepEqual(on({ 'index.html': promise }), []);
});

test('pages that only mention a rail, or are not about payments, are left alone', () => {
    assert.deepEqual(on({ 'index.html': page('<h1>Loan simulator</h1><p>Compare Pix, boleto and card interest rates</p>') }), []);
    assert.deepEqual(on({ 'index.html': page('<h1>Todo</h1>', 'setTimeout(function(){ done = true; }, 500)') }), []);
    assert.deepEqual(on({ 'index.html': page('<h1>Tickets</h1><p>Show this QR code at the door</p>', 'new QRCode(el, ticketId)') }), []);
    assert.deepEqual(on({ 'index.html': page('<div class="owner-panel"><button onclick="markAsPaid(id)">Mark paid</button></div><p>Pay by transfer</p>' + INSTRUCTIONS) }), []);
});

// ---------------------------------------------------------------- each finding
const BAD = {
    PH01: page('<button onclick="pagar()">Pagar</button><p>Pagamento aprovado!</p>'),
    PH02: page('<button onclick="pagar()">Pagar</button><p>Pagamento em simulacao, em producao integre o gateway</p>'),
    PH03: page('<button onclick="pagar()">Pagar</button>', 'function pagar(){ setTimeout(function(){ document.title = "pago com sucesso"; }, 1500); }'),
    PH04: page('<button onclick="pagar()">Pagar</button>', 'function pagar(){ var ok = Math.random() > 0.3; show(ok ? "approved" : "declined"); }'),
    PH05: page('<button onclick="pagar()">Pagar agora</button>', 'function pagar(){ order.status = "paid"; save(); }'),
    PH06: page('<form><input name="cardnumber" placeholder="Card number"></form>'),
    PH07: page('<p>Pague com Pix: escaneie o QR code</p><canvas id="qr"></canvas>'),
    PH08: page('<p>Pague com Pix ou transferencia</p>'),
    PH09: page('<p>Pague com Pix</p><section data-pay-instructions><p>Metodo: Pix</p></section>'),
    PH10: page(`<p>Pague com Pix</p>${INSTRUCTIONS}<p>Chave: 123e4567-e89b-12d3-a456-426614174000</p>`),
    PH11: page('<button>Pay with credit card</button>'),
    PH12: page('<script src="https://js.stripe.com/v3/"></script><p>Buy</p>'),
    PH13: page('<button onclick="vibe.pay.checkout({item:\'a\'})">Buy</button>', "if (location.search.indexOf('vibe_pay=success') >= 0) { show('Thank you, you are in'); }"),
};
for (const [id, html] of Object.entries(BAD)) {
    test(`${id}: ${PAY_HONEST_FINDINGS[id]}`, () => {
        const list = on({ 'index.html': html });
        assert.ok(has(list, id), `${id} not found in ${JSON.stringify(list)}`);
        assert.ok(list.every((p) => /^\[PH\d\d\] \S/.test(p)), 'every problem starts with its id');
    });
}
test('every documented finding id has a fixture above, and no fixture uses an undocumented id', () => {
    assert.deepEqual(Object.keys(BAD).sort(), Object.keys(PAY_HONEST_FINDINGS).sort());
    for (const html of Object.values(BAD)) for (const id of ids(on({ 'index.html': html }))) assert.ok(PAY_HONEST_FINDINGS[id]);
});

test('a typical fake Pix modal (pt-BR) is rejected with several findings and the instructions version is accepted', () => {
    const fake = page(`<button onclick="abrir()">Pagar</button><div id="modal"><h2>Pague com Pix</h2><p>Escaneie o QR code</p><canvas id="qr"></canvas><p id="st">Aguardando...</p></div>`,
        `function abrir(){ setTimeout(function(){ document.getElementById('st').textContent = 'Pagamento aprovado!'; pago = true; }, 3000); } QRCode.toCanvas(document.getElementById('qr'), '00020126xxxx');`);
    const list = on({ 'index.html': fake });
    for (const id of ['PH01', 'PH03', 'PH07']) assert.ok(has(list, id), id);
    assert.deepEqual(on({ 'index.html': page(`<h1>Loja</h1><p>Pague com Pix</p>${INSTRUCTIONS}`) }), []);
});

test('PH01 also catches received-style claims in English, Spanish and Indonesian, and a missing confirm on a Stripe page', () => {
    for (const t of ['<p>Payment received, thank you</p>', '<p>Gracias por tu pago</p>', '<p>Pembayaran diterima</p>', '<p>Your payment was successful</p>']) assert.ok(has(on({ 'index.html': page('<button onclick="pay()">Pay now</button>' + t) }), 'PH01'), t);
    const stripeNoConfirm = page('<button onclick="vibe.pay.checkout({item:\'a\'})">Buy</button><p>Payment successful</p>');
    assert.ok(has(on({ 'index.html': stripeNoConfirm }), 'PH01'));
});

// ---------------------------------------------------------------- invented payment destinations
test('PH10: UPI ids, Pix payloads and keys, IBANs, CLABEs, paybill and account numbers must come from the creator\'s own text', () => {
    const cases = [
        ['<p>Pay via UPI to shop123@okaxis</p>', 'shop123@okaxis'],
        ['<a href="upi://pay?pa=shop123@ybl&pn=Shop">Pay UPI</a>', 'shop123@ybl'],
        [`<p>Pay by bank transfer: ${IBAN}</p>`, IBAN],
        [`<p>Pago por transferencia SPEI CLABE ${CLABE}</p>`, CLABE],
        ['<p>Pay with M-Pesa: Paybill 123456</p>', 'paybill 123456'],
        ['<p>Pay by transfer. Account number 12345678901</p>', '12345678901'],
        ['<p>Pague por Pix, chave +55 11 91234-5678</p>', '+55 11 91234-5678'],
        ['<p>Pague por Pix 000201010212260014br.gov.bcb.pix0136123e4567-e89b-12d3-a456-4266141740005204000053039865802BR5909Loja Teste6009Sao Paulo62070503***6304ABCD</p>', '000201010212260014br.gov.bcb.pix0136123e4567-e89b-12d3-a456-4266141740005204000053039865802BR5909Loja Teste6009Sao Paulo62070503***6304ABCD'],
    ];
    for (const [html, written] of cases) {
        const f = { 'index.html': page(html + INSTRUCTIONS) };
        assert.ok(has(on(f, ''), 'PH10'), `not flagged: ${html.slice(0, 50)}`);
        assert.ok(!has(on(f, `the creator wrote: ${written}`), 'PH10'), `flagged although the creator wrote it: ${html.slice(0, 50)}`);
    }
});
test('PH10 compares ignoring spaces, case and punctuation, and an edit may keep what the earlier version already held', () => {
    const f = { 'index.html': page(`<p>Pay by bank transfer: ${IBAN}</p>${INSTRUCTIONS}`) };
    assert.ok(!has(on(f, 'iban gb82west12345698765432'), 'PH10'));
    assert.ok(!has(on(f, `previous version: ${IBAN}`), 'PH10'));
});
test('paymentIdentifiers: invalid checksums, ordinary numbers and prices are not destinations', () => {
    for (const t of ['GB82 WEST 1234 5698 7654 33', '012345678901234567', 'Order 12345678901', 'Total R$ 1.234,50', 'call 555 0100', 'Paybill', 'id 123e4567-e89b-12d3-a456-426614174000']) assert.equal(paymentIdentifiers(t).size, 0, t);
    assert.ok(paymentIdentifiers(`IBAN ${IBAN}`).size === 1);
});

test('problem texts never echo what was found (no account, id or key in the message)', () => {
    const f = { 'index.html': page(`<p>Pay via UPI to shop123@okaxis, ${IBAN}, key ${['pk', 'test', 'ABCDEFGH12345678'].join('_')}</p><input name="cardnumber">`) };
    const all = on(f).join('\n');
    for (const secret of ['shop123', 'okaxis', 'GB82', 'WEST', 'ABCDEFGH', '5698']) assert.ok(!all.includes(secret), secret);
});

test('platform files (the SDK, hooks, pack config) are never scanned', () => {
    const files = { 'index.html': page('<h1>x</h1>'), 'vibe.js': SDK, 'hooks.js': '/* hooks.js */ window.pix = "shop@okaxis"', 'pack.config.js': 'window.PACK_CONFIG = {}' };
    assert.deepEqual(on(files), []);
});

// ---------------------------------------------------------------- wiring
test('staticChecks runs the checks only with payHonest on, and the instructions are fed back as ordinary problems', () => {
    const files = { 'index.html': BAD.PH06 };
    assert.ok(!staticChecks(files).problems.some((p) => /^\[PH/.test(p)));
    const r = staticChecks(files, { payHonest: true });
    assert.ok(r.problems.some((p) => /^\[PH06\]/.test(p)));
    assert.equal(r.ok, false);
});

test('the rules teach the block, the proof step, creator-only details, status, confirm, and forbid the fake patterns', () => {
    for (const re of [/data-pay-instructions/, /data-pay-proof/, /pay first, then send the proof/i, /awaiting payment/, /ONLY payment details the creator wrote/, /NEVER invent/, /vibe\.pay\.confirm\(\)/, /if \(r\.paid\)/, /CURRENT state/, /never describe content as "protected"/, /no QR code you draw/, /Pix, UPI, QRIS, M-Pesa/]) assert.match(PAY_HONEST_RULES, re);
    assert.match(AUTH_CODE_RULES, /requestCode/); assert.match(AUTH_CODE_RULES, /verifyCode/); assert.match(AUTH_CODE_RULES, /too_many_attempts/);
    assert.doesNotMatch(PAY_HONEST_RULES + AUTH_CODE_RULES, /[^\x00-\x7f]/, 'ASCII only');
});

test('the browser-check fake offers confirm and the code methods only when the shipped SDK has them', async () => {
    const mk = (extra) => ({ vibe: { api() {}, ai: {}, ...extra }, location: { assign() { throw new Error('never navigates'); }, href: 'x' } });
    const bare = mk({}); installFake(bare);
    assert.equal(bare.vibe.pay.confirm, undefined); assert.equal(bare.vibe.auth.requestCode, undefined); assert.equal(bare.vibe.auth.verifyCode, undefined);
    const w = mk({ pay: { confirm() {} }, auth: { requestCode() {}, verifyCode() {} } }); installFake(w);
    assert.deepEqual(JSON.parse(JSON.stringify(await w.vibe.pay.confirm())), { paid: false, state: 'pending' });
    await assert.rejects(() => w.vibe.pay.confirm({ sessionId: 'nope' }), (e) => e.code === 'bad_request');
    assert.deepEqual(JSON.parse(JSON.stringify(await w.vibe.auth.requestCode('a@example.com'))), { ok: true });
    assert.equal((await w.vibe.auth.verifyCode('a@example.com', '123456')).email, 'check@example.test');
    await assert.rejects(() => w.vibe.auth.verifyCode('a@example.com', '12'), (e) => e.code === 'invalid_code');
});

test('with the flag on the base vibe.pay rule that says to thank the buyer from the address bar is replaced; off it is untouched', () => {
    const base = fs.readFileSync(fileURLToPath(new URL('../../lib/vibe.js', import.meta.url)), 'utf8');
    const OLD = 'read it with URLSearchParams and show a thank-you or a "payment cancelled" message';
    assert.ok(base.includes(OLD), 'the sentence this replaces still exists in VIBE_RULES');
    const rules = `before ${OLD} after`;
    assert.equal(withPayHonestRules(rules, false), rules);
    const on = withPayHonestRules(rules, true);
    assert.ok(!on.includes(OLD)); assert.match(on, /treat \?vibe_pay=success as NOTHING until vibe\.pay\.confirm\(\) says paid/);
});

test('cost bounds: a file is read only up to MAX_FILE characters and the whole app up to MAX_TOTAL, so nothing past them is judged', () => {
    const card = '<input name="cardnumber">';
    const doc = (body) => `<!DOCTYPE html><html><head><meta name="viewport" content="width=device-width"></head><body>${body}</body></html>`;
    assert.ok(has(on({ 'index.html': doc(card) }), 'PH06'), 'the field is found inside the file cap');
    assert.deepEqual(on({ 'index.html': doc(`<!--${'x'.repeat(MAX_FILE)}-->${card}`) }), [], 'past MAX_FILE is not read');
    const quiet = `var a = 1;${' '.repeat(MAX_FILE - 20)}`;
    assert.deepEqual(on({ 'index.html': doc(''), 'a.js': quiet, 'b.js': quiet, 'c.js': quiet, 'd.js': card }), [], 'a file that starts past MAX_TOTAL is not read');
    assert.ok(has(on({ 'index.html': doc(''), 'a.js': quiet, 'b.js': quiet, 'd.js': card }), 'PH06'), 'the same file inside the total cap is read');
});
