import test from 'node:test';
import assert from 'node:assert/strict';
import { paymentAdvisories } from '../../lib/payments.js';
import { SECTIONS } from '../../lib/localeRules.js';

const page = (body = '', script = '') => `<!doctype html><html lang="pt-BR"><head><title>t</title></head><body>${body}<script>${script}</script></body></html>`;
const adv = (body, script, prompt = '') => paymentAdvisories({ 'index.html': page(body, script) }, { prompt });

test('the pilot pt-BR fake Pix flow is flagged', () => {
    const body = '<div id="pixModal">Escaneie o QR code ou copie a chave Pix abaixo.</div><small>Código gerado para simulação. Em produção, integre com seu processador Pix real.</small>';
    const out = adv(body, 'function generatePixQr(){ drawQr(); }');
    assert.ok(out.length >= 1);
    assert.match(out.join(' '), /simulat|fake|pretend/i);
});

test('card number, expiry and CVV fields are flagged', () => {
    assert.match(adv('<input name="cardNumber" placeholder="1234"><input id="cvv">', '').join(' '), /card/i);
    assert.match(adv('<input autocomplete="cc-number">', '').join(' '), /card/i);
});

test('a Pix key, UPI id or IBAN shown as plain copyable text, and a payment link, are fine', () => {
    const body = '<div id="payInfo"><p>Pague por Pix. Chave:</p><code id="pixKey"></code><button id="copyKey">Copiar</button></div><a id="payLink" href="#">Pagar</a>';
    const script = "const OWNER_SETTINGS = { whatsappNumber: '', paymentLink: '', pixKey: '' }; navigator.clipboard.writeText(OWNER_SETTINGS.pixKey);";
    assert.deepEqual(adv(body, script), []);
});

test('a upi:// link built from the owner UPI id is fine', () => {
    const script = "const OWNER_SETTINGS = { upiId: '' }; const href = 'upi://pay?pa=' + encodeURIComponent(OWNER_SETTINGS.upiId) + '&am=' + total;";
    assert.deepEqual(adv('<a id="upi">UPI</a>', script), []);
});

test('a upi:// link with a literal made-up id is flagged', () => {
    assert.match(adv('', "const href = 'upi://pay?pa=shop@upi&pn=Shop&am=' + total;").join(' '), /owner|made-up|literal/i);
});

test('the payment rules name what to build instead', () => {
    const t = SECTIONS.payments;
    for (const w of ['Stripe', 'paymentLink', 'Copy', 'Pix', 'UPI', 'transfer']) assert.ok(t.includes(w), w);
    assert.match(t, /no fake|never (?:build|write|simulate)|do not (?:build|simulate)/i);
});
