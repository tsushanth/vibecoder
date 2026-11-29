// Ordinary apps that mention payments, cards, Pix or "paid" must pass the honest-payments checks untouched. Each fixture is a real kind of
// app (pantry tracker, loan calculator, cash-on-delivery shop, bill tracker, explainers, a game with coins) and must produce no problem.
// The positive fixtures are in payhonest.test.mjs; these are the ones that earlier, looser patterns rejected.
import test from 'node:test';
import assert from 'node:assert/strict';
import { payHonestProblems, paymentIdentifiers } from '../../lib/payhonest.js';

const page = (body, js = '') => `<!DOCTYPE html><html><head><meta name="viewport" content="width=device-width"></head><body>${body}<!--${'x'.repeat(250)}--><script>${js}</script></body></html>`;
const on = (files, knownText = '', extra = {}) => payHonestProblems(files, { enabled: true, knownText, ...extra });
const ok = (name, html, known) => test(`not rejected: ${name}`, () => assert.deepEqual(on({ 'index.html': html }, known), []));

ok('pantry app with an expiry date field', page('<h1>Pantry</h1><input id="expiry" placeholder="Expiration date"><input name="expiry-month" autocomplete="cc-exp"><button onclick="add()">Add item</button>', 'function add(){ items.push({expiry: document.getElementById("expiry").value}); }'));
ok('coupon app with an expiry field and a code', page('<input placeholder="Coupon expiry"><input placeholder="Security code for your account">'));
ok('mortgage payment simulator', page('<h1>Mortgage payment simulator</h1><p>Run a simulation of your monthly payments</p><input id="amount"><button onclick="calc()">Calculate</button>', 'function calc(){ out.textContent = "Monthly payment: " + (a / n).toFixed(2); }'));
ok('loan simulator that compares rails', page('<h1>Loan simulator</h1><p>Compare Pix, boleto and card interest rates</p>'));
ok('cash on delivery shop', page('<h1>Bakery</h1><button onclick="placeOrder()">Place order</button><p>Payment: cash on delivery. Order confirmed on WhatsApp.</p>', 'function placeOrder(){ document.title = "Order sent"; }'));
ok('game that sells things for coins', page('<button onclick="buy()">Buy now</button><p>Payment of 5 coins approved</p>', 'function buy(){ coins -= 5; }'));
ok('bill tracker that marks bills paid', page('<h1>Bills</h1><button onclick="markPaid(1)">Mark paid</button><div class="paid">paid</div>', 'var bills = [{id:1, status:"paid", amount: 20}]; function markPaid(id){ bills.find(function(b){return b.id===id;}).paid = true; } function renderPayments(){ list.innerHTML = ""; } function addPayment(x){ bills.push({status:"paid", amount:x}); }'));
ok('invoice tracker with a paid status and a payment simulator word', page('<h1>Rent tracker</h1><p>Payment history</p><script></script>', 'function togglePaid(r){ r.paid = true; r.status = "paid"; }'));
ok('explainer: what Pix is', page("<h1>Pix</h1><p>Pix is Brazil's instant payment system.</p><h2>How UPI works</h2><p>UPI links bank accounts. A wire transfer in physics is not a payment; EFT is electronic funds transfer.</p>"));
ok('a toast that hides after two seconds on a page about payments', page('<button onclick="pay()">Pay now</button><div id="t">Payment saved</div>', 'function pay(){ t.style.display = "block"; setTimeout(function(){ t.style.display = "none"; }, 2000); }'));
ok('a ticket app with a QR code', page('<h1>Tickets</h1><p>Show this QR code at the door</p>', 'new QRCode(el, ticketId)'));
ok('a Pix explainer with a QR mention', page('<h1>How Pix works</h1><p>You scan a QR code with your bank app.</p>'));
ok('a stripe page that confirms and gates the thank-you on paid', page('<button onclick="vibe.pay.checkout({item:\'a\'})">Buy</button>', "vibe.pay.confirm().then(function (r) { if (r.paid) { show('Payment successful'); } else { show('We are confirming your payment'); } });"));
ok('a quiz game with a timer and the word success', page('<h1>Quiz</h1>', 'setTimeout(function(){ status = "success"; }, 500)'));

test('a Pix key written with a country code when the creator typed it without', () => {
    const html = page('<p>Pague por Pix</p><section data-pay-instructions><p data-pay-proof>Pague primeiro e envie o comprovante para a loja.</p></section><p>Chave: +55 11 91234-5678</p>');
    assert.deepEqual(on({ 'index.html': html }, 'minha chave pix e 11912345678'), []);
    assert.ok(on({ 'index.html': html }, '').some((p) => /^\[PH10\]/.test(p)));
});

test('a destination far from any payment word is not a destination (an IBAN-shaped serial number in a parts list)', () => {
    assert.equal(paymentIdentifiers('Part number GB82 WEST 1234 5698 7654 32 in stock').size, 0);
    assert.equal(paymentIdentifiers('Bank transfer to GB82 WEST 1234 5698 7654 32').size, 1);
});

test('an edit is judged only on the files the model changed; the saved app is read for context but never rejected', () => {
    const old = page('<button onclick="pagar()">Pagar</button><p>Pagamento aprovado!</p>');
    const files = { 'index.html': old, 'extra.js': 'var x = 1;' };
    assert.ok(on(files).some((p) => /^\[PH01\]/.test(p)), 'whole app: found');
    assert.deepEqual(on(files, '', { changedPaths: ['extra.js'] }), [], 'the model only touched extra.js');
    assert.ok(on(files, '', { changedPaths: ['index.html'] }).some((p) => /^\[PH01\]/.test(p)));
});

test('the confirm exemption needs the result to be read: a bare vibe.pay.confirm() elsewhere does not excuse a fake success', () => {
    const bare = page('<button onclick="vibe.pay.checkout({item:\'a\'})">Buy</button>', "vibe.pay.confirm(); showThanks('Thank you for your payment');");
    assert.ok(on({ 'index.html': bare }).some((p) => /^\[PH01\]/.test(p)));
    const fakePix = page('<button onclick="pagar()">Pagar com Pix</button><p>Pagamento recebido</p>', "function other(){ vibe.pay.confirm(); } ");
    assert.ok(on({ 'index.html': fakePix }).some((p) => /^\[PH01\]/.test(p)));
    const gated = page('<button onclick="vibe.pay.checkout({item:\'a\'})">Buy</button>', "vibe.pay.confirm().then(function (r) { if (r.paid) { showThanks('Thank you for your payment'); } });");
    assert.deepEqual(on({ 'index.html': gated }), []);
});
