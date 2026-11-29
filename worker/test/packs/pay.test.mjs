import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadHooks, plain } from './load.mjs';

// No real payee identifier appears here: UUIDs, e-mails and numbers are synthetic, and the IBANs/CLABE are the published
// example values from the IBAN registry and Banxico documentation.
// hooks-pay.js is UNUSED and NOT WIRED (scope change 2026-11-29); these tests keep it honest.
const { hooks } = loadHooks({ pay: true });
const vectors = JSON.parse(fs.readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), 'fixtures', 'pix-vectors.json'), 'utf8'));
const pix = (p) => plain(hooks.pay.pix.payload(p));
const upi = (p) => plain(hooks.pay.upi.link(p));
const bank = (p, o) => plain(hooks.pay.bank.block(p, o));

// ---------------------------------------------------------------- Pix (BR Code EMV, BCB manual section 2.6 / 6.1)
test('CRC16 (poly 0x1021, init 0xFFFF) matches the published check value for "123456789"', () => {
    assert.equal(hooks.pay.pix.crc16('123456789'), '29B1');
    assert.equal(vectors.crcCheck123456789, '29B1', 'and the independent generator agrees');
});

test('the BCB manual example (random key, "Fulano de Tal", BRASILIA, no amount) ends in the manual\'s CRC 1D3D', () => {
    const r = pix({ key: '123e4567-e12b-12d1-a456-426655440000', name: 'Fulano de Tal', city: 'BRASILIA' });
    assert.equal(r.ok, true);
    assert.equal(r.payload, '00020126580014br.gov.bcb.pix0136123e4567-e12b-12d1-a456-4266554400005204000053039865802BR5913Fulano de Tal6008BRASILIA62070503***63041D3D');
    assert.equal(r.payload.slice(-4), '1D3D');
    assert.equal(r.keyType, 'random');
});

test('22 payloads built by an independent implementation (Python TLV + binascii.crc_hqx) are reproduced exactly', () => {
    assert.equal(vectors.cases.length, 22);
    for (const c of vectors.cases) {
        const amountMinor = c.amount ? Math.round(Number(c.amount) * 100) : undefined;
        const r = pix({ key: c.payee, name: c.name, city: c.city, amountMinor, txid: c.txid === '***' ? undefined : c.txid, text: c.text || undefined });
        assert.equal(r.ok, true, JSON.stringify(c) + JSON.stringify(r));
        assert.equal(r.payload, c.payload);
    }
});

// Parse the payload back as TLV so a length error cannot hide behind a matching CRC.
function parseTlv(s) {
    const out = [];
    for (let i = 0; i < s.length;) { const tag = s.slice(i, i + 2); const len = Number(s.slice(i + 2, i + 4)); out.push([tag, s.slice(i + 4, i + 4 + len)]); i += 4 + len; }
    return out;
}
test('every payload parses as TLV to the end, with the fixed tags in order', () => {
    for (const c of vectors.cases) {
        const tlvs = parseTlv(c.payload);
        assert.equal(tlvs.map(([t, v]) => t + String(v.length).padStart(2, '0') + v).join(''), c.payload, 'lengths consume the whole string');
        const r = pix({ key: c.payee, name: c.name, city: c.city, amountMinor: c.amount ? Math.round(Number(c.amount) * 100) : undefined });
        assert.deepEqual(parseTlv(r.payload).map(([t]) => t), c.amount ? ['00', '26', '52', '53', '54', '58', '59', '60', '62', '63'] : ['00', '26', '52', '53', '58', '59', '60', '62', '63']);
    }
});

test('amount comes from integer minor units with two decimals, never a float string', () => {
    const base = { key: 'loja@example.com', name: 'Loja', city: 'SAO PAULO' };
    for (const [minor, text] of [[1, '0.01'], [150, '1.50'], [1550, '15.50'], [100000, '1000.00'], [123456, '1234.56'], [999999999, '9999999.99']]) {
        const r = pix({ ...base, amountMinor: minor });
        assert.equal(parseTlv(r.payload).find(([t]) => t === '54')[1], text);
    }
    assert.equal(pix({ ...base, amountMinor: 0 }).payload.includes('5404'), false, 'zero means no amount');
    for (const bad of [-1, 1.5, '12', NaN, 1e15]) assert.equal(pix({ ...base, amountMinor: bad }).ok, false, String(bad));
});

test('name and city are folded to ASCII and cut to 25 and 15 characters; accents never reach the payload', () => {
    const r = pix({ key: 'loja@example.com', name: 'Padaria São João da Conceição Ltda', city: 'São José do Rio Preto' });
    const t = Object.fromEntries(parseTlv(r.payload));
    assert.equal(t['59'], 'Padaria Sao Joao da Conce');
    assert.ok(t['59'].length <= 25 && t['60'].length <= 15);
    assert.equal(t['60'], 'Sao Jose do Rio');
    assert.match(r.payload, /^[\x20-\x7E]+$/);
});

test('txid is 1-25 letters or digits or *** ; the free text shares the 99-character account-info space with the key', () => {
    const base = { key: 'loja@example.com', name: 'Loja', city: 'SAO PAULO' };
    assert.equal(pix({ ...base, txid: 'ABC-123' }).ok, false);
    assert.equal(pix({ ...base, txid: 'A'.repeat(26) }).ok, false);
    assert.equal(pix({ ...base, txid: 'A'.repeat(25) }).ok, true);
    const long = pix({ ...base, text: 'x'.repeat(200) });
    assert.equal(long.ok, true);
    assert.equal(long.textTruncated, true);
    const mai = parseTlv(long.payload).find(([t]) => t === '26')[1];
    assert.ok(mai.length <= 99, String(mai.length));
    assert.ok(parseTlv(mai).find(([t]) => t === '02')[1].length <= 72);
});

test('keys: type is recognised, a key that does not look like any Pix key type is refused', () => {
    const k = (key) => pix({ key, name: 'Loja', city: 'SAO PAULO' });
    assert.equal(k('0b8c1a2e-5f3d-4a6b-9c7e-1d2f3a4b5c6d').keyType, 'random');
    assert.equal(k('loja@example.com').keyType, 'email');
    assert.equal(k('+5511912345678').keyType, 'phone');
    assert.equal(k('12345678901').keyType, 'cpf');
    assert.equal(k('12345678901234').keyType, 'cnpj');
    for (const bad of ['', 'not a key', '+55119', 'a@b', 'x'.repeat(78) + '@example.com', null, undefined]) {
        const r = k(bad);
        assert.equal(r.ok, false, String(bad)); assert.equal(r.reason, 'bad_key');
    }
});

test('missing name or city is refused, never filled with an invented one', () => {
    assert.equal(pix({ key: 'loja@example.com', city: 'SAO PAULO' }).ok, false);
    assert.equal(pix({ key: 'loja@example.com', name: 'Loja' }).ok, false);
    assert.equal(pix({ key: 'loja@example.com', name: '   ', city: 'X' }).reason, 'bad_name');
});

test('a Pix payload is built only from the arguments (no hidden state): same input, same output', () => {
    const p = { key: 'loja@example.com', name: 'Loja', city: 'RECIFE', amountMinor: 990, txid: 'PED1' };
    assert.equal(pix(p).payload, pix({ ...p }).payload);
});

// ---------------------------------------------------------------- UPI (upi://pay: pa, pn, am, cu, tn)
test('UPI link has the documented parameters, percent-encoded, with the amount from minor units', () => {
    const r = upi({ vpa: 'shop@examplebank', name: 'Test Shop', amountMinor: 15050, note: 'Order AB12CD' });
    assert.equal(r.ok, true);
    assert.equal(r.url, 'upi://pay?pa=shop@examplebank&pn=Test%20Shop&am=150.50&cu=INR&tn=Order%20AB12CD');
    assert.equal(r.vpa, 'shop@examplebank');
});

test('UPI: Hindi and Arabic names and notes are UTF-8 percent-encoded and decode back', () => {
    for (const name of ['गुप्ता किराना', 'متجر النور', 'Dükkân']) {
        const r = upi({ vpa: 'shop@examplebank', name, amountMinor: 100, note: name });
        assert.match(r.url, /^[\x21-\x7E]+$/, 'ASCII only, no spaces');
        const q = new URLSearchParams(r.url.slice('upi://pay?'.length));
        assert.equal(q.get('pn'), name);
        assert.equal(q.get('tn'), name);
    }
});

test('UPI: characters that would add or change parameters are encoded, not passed through', () => {
    const r = upi({ vpa: 'shop@examplebank', name: 'A&B=C#D?E', amountMinor: 100, note: 'x&am=1' });
    const q = new URLSearchParams(r.url.slice('upi://pay?'.length));
    assert.equal(q.get('pn'), 'A&B=C#D?E'); assert.equal(q.get('am'), '1.00'); assert.equal(q.get('tn'), 'x&am=1');
    assert.deepEqual([...q.keys()], ['pa', 'pn', 'am', 'cu', 'tn']);
});

test('UPI: no amount means the customer types it; a bad VPA, amount or currency is refused', () => {
    assert.equal(upi({ vpa: 'shop@examplebank', name: 'Shop' }).url, 'upi://pay?pa=shop@examplebank&pn=Shop&cu=INR');
    for (const vpa of ['', 'shop', 'shop@', '@bank', 'sh op@bank', 'shop@bank&am=1', 'a'.repeat(80) + '@bank', 'shop@bank@bank', null]) assert.equal(upi({ vpa, name: 'S' }).ok, false, String(vpa));
    for (const amountMinor of [-5, 1.5, '100', NaN]) assert.equal(upi({ vpa: 'shop@examplebank', name: 'S', amountMinor }).ok, false, String(amountMinor));
    assert.equal(upi({ vpa: 'shop@examplebank', name: 'S', currency: 'USD' }).reason, 'currency_not_supported');
    assert.equal(upi({ vpa: 'shop@examplebank', name: '' }).reason, 'bad_name');
});

test('UPI: a long note is cut to 50 characters', () => {
    const r = upi({ vpa: 'shop@examplebank', name: 'S', amountMinor: 100, note: 'n'.repeat(120) });
    assert.equal(new URLSearchParams(r.url.slice(10)).get('tn').length, 50);
    assert.equal(r.noteTruncated, true);
});

// ---------------------------------------------------------------- bank-transfer block
test('IBAN mod-97 accepts the published registry examples for the pack countries and refuses a changed digit', () => {
    const good = { TR: 'TR33 0006 1005 1978 6457 8413 26', SA: 'SA03 8000 0000 6080 1016 7519', AE: 'AE07 0331 2345 6789 0123 456', EG: 'EG38 0019 0005 0000 0000 2631 8000 2', PK: 'PK36 SCBL 0000 0011 2345 6702', MA: 'MA64 0115 1900 0001 2050 0053 4921', GB: 'GB82 WEST 1234 5698 7654 32', DE: 'DE89 3704 0044 0532 0130 00' };
    for (const [cc, iban] of Object.entries(good)) {
        assert.equal(hooks.pay.bank.validateIban(iban), true, iban);
        assert.equal(hooks.pay.bank.validateIban(iban.replace(/\d(?= |$)/, (d) => String((Number(d) + 1) % 10))), false, 'typo in ' + cc);
    }
    assert.equal(hooks.pay.bank.validateIban('TR33 0006 1005 1978 6457 8413'), false, 'too short for TR (26)');
    assert.equal(hooks.pay.bank.validateIban('XX00 1234'), false);
    assert.equal(hooks.pay.bank.validateIban(''), false);
});

test('CLABE: 18 digits with the published check digit', () => {
    assert.equal(hooks.pay.bank.validateClabe('002010077777777771'), true);
    assert.equal(hooks.pay.bank.validateClabe('002010077777777772'), false);
    assert.equal(hooks.pay.bank.validateClabe('00201007777777777'), false);
    assert.equal(hooks.pay.bank.validateClabe('00201007777777777a'), false);
});

test('bank block: labelled lines in the shop language, each with a copy value, reference and amount included', () => {
    const r = bank({ country: 'TR', bank: 'Ornek Banka', holder: 'Ornek Magaza', account: 'TR33 0006 1005 1978 6457 8413 26', reference: 'AB12CD', amountMinor: 15000, currency: 'TRY' }, { lang: 'tr' });
    assert.equal(r.ok, true);
    assert.equal(r.check, 'iban');
    assert.deepEqual(r.lines.map((l) => l.label), ['Banka', 'Hesap sahibi', 'IBAN', 'Açıklama', 'Tutar']);
    assert.equal(r.lines[2].copy, 'TR330006100519786457841326');
    assert.match(r.text, /IBAN: TR33 0006 1005 1978 6457 8413 26/);
    assert.match(r.text, /Tutar: .*150/);
    assert.match(r.note, /format/i, 'says the format looks right and nothing more');
});

test('bank block: CLABE for MX, NUBAN length for NG, free digits for ID, unchecked for others', () => {
    assert.equal(bank({ country: 'MX', holder: 'Tienda', account: '002010077777777771' }, { lang: 'es-419' }).lines.some((l) => l.label === 'CLABE'), true);
    assert.equal(bank({ country: 'MX', holder: 'Tienda', account: '002010077777777772' }, { lang: 'es-419' }).reason, 'bad_clabe');
    assert.equal(bank({ country: 'NG', holder: 'Shop', account: '0123456789' }, { lang: 'en' }).ok, true);
    assert.equal(bank({ country: 'NG', holder: 'Shop', account: '012345678' }, { lang: 'en' }).reason, 'bad_nuban');
    assert.equal(bank({ country: 'ID', bank: 'Bank Contoh', holder: 'Toko', account: '1234567890' }, { lang: 'id' }).ok, true);
    assert.equal(bank({ country: 'ID', holder: 'Toko', account: '12ab' }, { lang: 'id' }).ok, false);
    const other = bank({ country: 'CO', holder: 'Tienda', account: '123-456-789' }, { lang: 'es-419' });
    assert.equal(other.ok, true); assert.equal(other.check, 'unchecked');
    assert.equal(bank({ country: 'TR', holder: 'X', account: 'TR33 0006 1005 1978 6457 8413 27' }, { lang: 'tr' }).reason, 'bad_iban');
    assert.equal(bank({ country: 'BR', account: '123' }, { lang: 'pt-BR' }).reason, 'bad_holder');
});

test('bank block text never contains a line for a field that was not given', () => {
    const r = bank({ country: 'ID', holder: 'Toko', account: '1234567890' }, { lang: 'en' });
    assert.deepEqual(r.lines.map((l) => l.label), ['Account holder', 'Account number']);
});

// ---------------------------------------------------------------- image block (static QR the owner supplied) and link-out
test('image block: only a bundled image path or a small data image; no remote, script or svg source', () => {
    const ok = (src) => plain(hooks.pay.image.block({ src, alt: 'QR', amountText: 'R$ 10,00' })).ok;
    assert.equal(ok('img/qris.png'), true);
    assert.equal(ok('qr.webp'), true);
    assert.equal(ok('data:image/png;base64,iVBORw0KGgo='), true);
    for (const bad of ['https://example.com/qr.png', '//example.com/qr.png', 'javascript:alert(1)', 'data:image/svg+xml;base64,PHN2Zz4=', '../qr.png', '/etc/qr.png', 'qr.png"onerror="x', 'file.html', '', null]) assert.equal(ok(bad), false, String(bad));
});

test('image block: markup is escaped and has no event handler', () => {
    const r = plain(hooks.pay.image.block({ src: 'img/q.png', alt: '"><script>x</script>', amountText: '<b>1</b>' }));
    assert.equal(r.ok, true);
    assert.doesNotMatch(r.html, /<script|<b>|onerror|onclick/i);
    assert.match(r.html, /&lt;script&gt;/);
});

test('link-out: https only, exact host or *.domain from the allowlist, no userinfo, no port', () => {
    const hosts = ['pay.example.com', '*.example.org'];
    const chk = (u) => plain(hooks.pay.link.check(u, hosts));
    assert.equal(chk('https://pay.example.com/l/abc').ok, true);
    assert.equal(chk('https://a.example.org/x').ok, true);
    assert.equal(chk('https://a.b.example.org/x').ok, true);
    for (const bad of ['http://pay.example.com/x', 'https://example.org/x', 'https://pay.example.com.evil.test/x', 'https://evil.test/pay.example.com', 'https://user@pay.example.com/x', 'https://pay.example.com:8443/x', 'javascript:alert(1)', 'https://xn--pay-example.com/', 'not a url', '', null, 'https://pay.example.com./x', 'https://notexample.org/x']) assert.equal(chk(bad).ok, false, String(bad));
    assert.equal(plain(hooks.pay.link.check('https://pay.example.com/x', [])).reason, 'host_not_allowed', 'empty allowlist allows nothing');
    assert.equal(plain(hooks.pay.link.check('https://pay.example.com/x')).ok, false, 'no allowlist given: nothing is allowed');
});

test('link-out reads its allowlist from the config when none is passed', () => {
    const { hooks: h } = loadHooks({ pay: true, PACK_CONFIG: { link_hosts: ['pay.example.com'] } });
    assert.equal(h.pay.link.check('https://pay.example.com/x').ok, true);
    assert.equal(h.pay.link.check('https://other.example.com/x').ok, false);
});

test('there is no QR encoder yet and the hooks say so instead of faking one', () => {
    assert.equal(hooks.qr.available, false);
    assert.equal(plain(hooks.qr.svg('anything')), null);
});

test('payment disclaimer exists in every pack language', () => {
    for (const lang of ['es-419', 'pt-BR', 'hi', 'hi-Latn', 'id', 'ar', 'tr', 'en']) assert.ok(hooks.pay.disclaimer(lang).length > 20, lang);
    assert.match(hooks.pay.disclaimer('en'), /shop owner/i);
});
