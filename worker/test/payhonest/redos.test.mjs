// Every honest-payments check is linear: a megabyte of hostile text must not stall the worker (the checks run synchronously on every
// generated file, and on the saved files of an edit). The shapes below are the ones that made earlier versions quadratic.
import test from 'node:test';
import assert from 'node:assert/strict';
import { payHonestProblems, MAX_FILE } from '../../lib/payhonest.js';
import { packProblems } from '../../lib/packchecks.js';
import { staticChecks } from '../../lib/checks.js';

const MB = 1_000_000;
const rep = (u) => u.repeat(Math.ceil(MB / u.length)).slice(0, MB);
const SHAPES = {
    input: '<input ', inputName: '<input name="x', inputCard: '<input placeholder="card ', svg: '<svg ', pathData: '"M1 2 3 4 5 6 7 8 9 ', dataUri: 'data:a/b,', pixPayload: '000201', email: 'a.b@', upiLink: 'upi://pay?pa=', pixUuid: ' pix 12345678-1234-1234-1234-',
    timeout: 'setTimeout(', confirm: 'vibe.pay.confirm ', anchor: '<a ', button: '<button ', fn: 'function f', payment: 'Payment ', iban: 'GB82 WEST ', digits: '1', paybill: 'pay bill ', account: 'account ',
    lt: '<', quote: '"', qr: 'QRCode(', random: 'Math.random()', paid: 'paid = ', pay: 'pay ', pix: 'pix ', cc: 'cc-', proof: 'data-pay-proof ', moneyDigits: '1,', moneySign: '$ 1 ', moneyUnit: '1.5 usd ', timerOrder: 'setTimeout(function(){ textContent = "order confirmed pago en " ', orderStep: 'order has been ', payOn: 'payment on ', cardAttr: '<input id="card number ', cvvAttr: "<input name='cvv ", noteAttr: '<input name="cvv_note ', coins: 'coins payBill() { paid = true ', cartWords: 'credit card cart basket ', trackerFn: 'function payRent(){ paid = true; } ', brPhone: '+55 11 ', railPay: 'pix payment ', sim: 'simulat payment ',
};
// the page always has a pay button, so every check that needs one is switched on
const wrap = (x) => `<!DOCTYPE html><html><head><meta name="viewport" content="width=device-width"></head><body><button onclick="pagar()">Pagar</button><script>${x}</script></body></html>`;
// Measured 5 to 40 ms per megabyte on a quiet machine (the 1 MB quadratic case this replaces took 97 s). The best of three tries is judged against a
// bound with headroom for a machine running the whole suite in parallel.
const LIMIT_MS = 250;

for (const [name, unit] of Object.entries(SHAPES)) {
    test(`1 MB of "${name}" is judged in linear time (all findings PH01..PH13)`, () => {
        for (const html of [rep(unit), wrap(rep(unit))]) {
            const runs = [0, 1, 2].map(() => { const t0 = performance.now(); payHonestProblems({ 'index.html': html }, { enabled: true, knownText: 'x' }); return performance.now() - t0; });
            assert.ok(Math.min(...runs) < LIMIT_MS, `${name}: ${runs.map(Math.round)} ms`);
        }
    });
}

test('the whole app is capped: many large files together cost no more than the cap allows', () => {
    const files = {};
    for (let i = 0; i < 30; i++) files[`f${i}.js`] = rep('<input name="x');
    const t0 = performance.now();
    payHonestProblems(files, { enabled: true });
    assert.ok(performance.now() - t0 < 400);
    assert.ok(MAX_FILE <= 200_000);
});

test('the pack checks and the vibe.pay card-input check that share these patterns are linear too (1 MB of unclosed tags)', () => {
    for (const unit of ['<input ', '<input name="x', '<svg ']) {
        const html = rep(unit);
        let t0 = performance.now();
        packProblems({ 'index.html': html }, { enabled: true, config: undefined });
        assert.ok(performance.now() - t0 < 1500, `packProblems ${unit}`);
        t0 = performance.now();
        staticChecks({ 'index.html': `<!DOCTYPE html><html><head><meta name="viewport" content="width=device-width"><script src="vibe.js"></script></head><body>${html}<script>vibe.pay.checkout({item:'a'})</script></body></html>` }, { vibe: true });
        assert.ok(performance.now() - t0 < 1500, `payProblems ${unit}`);
    }
});
