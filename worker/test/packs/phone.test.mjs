import test from 'node:test';
import assert from 'node:assert/strict';
import { loadHooks, plain } from './load.mjs';

// Every number below is synthetic (sequential digits), never a real person's or shop's number: this repo is public.
const { hooks } = loadHooks();
const norm = (input, country) => plain(hooks.phone.normalize(input, country));

// [country, national input, international input, expected wa.me digits]
const CASES = [
    ['BR', '(11) 91234-5678', '+55 11 91234-5678', '5511912345678'],
    ['MX', '55 1234 5678', '+52 55 1234 5678', '525512345678'],
    ['AR', '11 2345-6789', '+54 11 2345 6789', '541123456789'],
    ['CO', '321 234 5678', '+57 321 234 5678', '573212345678'],
    ['CL', '9 1234 5678', '+56 9 1234 5678', '56912345678'],
    ['PE', '912 345 678', '+51 912 345 678', '51912345678'],
    ['IN', '91234 56789', '+91 91234 56789', '919123456789'],
    ['ID', '0812-3456-789', '+62 812 3456 789', '628123456789'],
    ['EG', '010 1234 5678', '+20 10 1234 5678', '201012345678'],
    ['SA', '050 123 4567', '+966 50 123 4567', '966501234567'],
    ['AE', '050 123 4567', '+971 50 123 4567', '971501234567'],
    ['MA', '0612-345678', '+212 612-345678', '212612345678'],
    ['TR', '0532 123 45 67', '+90 532 123 45 67', '905321234567'],
    ['VN', '091 234 5678', '+84 91 234 5678', '84912345678'],
    ['PK', '0300 1234567', '+92 300 1234567', '923001234567'],
    ['KE', '0712 345678', '+254 712 345678', '254712345678'],
    ['NG', '0802 123 4567', '+234 802 123 4567', '2348021234567'],
    ['PH', '0917 123 4567', '+63 917 123 4567', '639171234567'],
];

for (const [country, national, intl, digits] of CASES) {
    test(`${country}: national, international (+), 00-prefixed and digits-only forms all give ${digits}`, () => {
        for (const input of [national, intl, '00' + intl.slice(1), digits, ` ${intl}\n`]) {
            const r = norm(input, country);
            assert.equal(r.ok, true, `${input} -> ${JSON.stringify(r)}`);
            assert.equal(r.digits, digits, input);
            assert.equal(r.e164, '+' + digits);
            assert.equal(r.country, country);
        }
    });
    test(`${country}: a number one digit short or long is refused, and so is text`, () => {
        // BR accepts 10 and 11 digits and ID 9 to 12, so one digit less (or more) can still be a valid length there
        if (country !== 'BR' && country !== 'ID') {
            const short = norm(national.replace(/\d(?=\D*$)/, ''), country);
            assert.equal(short.ok, false, JSON.stringify(short));
        }
        if (country !== 'ID') {
            const long = norm(national + '1', country);
            assert.equal(long.ok, false, JSON.stringify(long));
        }
        assert.equal(norm('call me ' + national, country).ok, false);
    });
}

test('a trunk 0 typed inside an international number is dropped (+52 0 is not a thing, +91 0... is)', () => {
    assert.equal(norm('+91 0 91234 56789', 'IN').digits, '919123456789');
    assert.equal(norm('+55 (0) 11 91234-5678', 'BR').digits, '5511912345678');
});

test('IN: a national number that happens to start with the country code 91 stays national', () => {
    assert.equal(norm('9123456789', 'IN').digits, '919123456789');
});

test('ID: 628123456789 with no plus is read as international (the rest is a mobile number), 0-prefixed stays national', () => {
    assert.equal(norm('628123456789', 'ID').digits, '628123456789');
    assert.equal(norm('08123456789', 'ID').digits, '628123456789');
});

test('MX and AR mobile-prefix variants are kept as typed and carry a warning that points at the test button', () => {
    const mx = norm('+52 1 55 1234 5678', 'MX');
    assert.equal(mx.ok, true); assert.equal(mx.digits, '5215512345678'); assert.ok(mx.warnings.includes('mobile_prefix_unverified'));
    const ar = norm('+54 9 11 2345 6789', 'AR');
    assert.equal(ar.ok, true); assert.equal(ar.digits, '5491123456789'); assert.ok(ar.warnings.includes('mobile_prefix_unverified'));
    assert.ok(norm('11 2345-6789', 'AR').warnings.includes('mobile_prefix_unverified'), 'AR national input gets the warning too (we never add the 9 ourselves)');
    assert.deepEqual(norm('55 1234 5678', 'MX').warnings, []);
});

test('a number that is valid in length but not a mobile pattern is accepted with a warning, not refused', () => {
    const r = norm('+55 11 3123-4567', 'BR'); // 10-digit national (landline shape)
    assert.equal(r.ok, true); assert.ok(r.warnings.includes('not_mobile_pattern'));
    assert.deepEqual(norm('(11) 91234-5678', 'BR').warnings, []);
});

test('7 and 16 digit inputs are refused with or without a country', () => {
    assert.equal(norm('1234567', 'BR').ok, false);
    assert.equal(norm('+1234567', null).ok, false);
    assert.equal(norm('+1234567890123456', null).ok, false);
    assert.equal(norm('1234567890123456', 'IN').ok, false);
});

test('a number with no country and no plus cannot be guessed', () => {
    const r = norm('912345678', null);
    assert.equal(r.ok, false); assert.equal(r.reason, 'country_required');
});

test('a plus number from a country we have no table for is accepted by the generic 8-15 digit rule', () => {
    const r = norm('+34 600 12 34 56', 'MX');
    assert.equal(r.ok, true); assert.equal(r.digits, '34600123456'); assert.equal(r.country, null);
    assert.equal(norm('+0 600 12 34 56', null).ok, false, 'E.164 numbers never start with 0');
});

test('a plus number whose code belongs to another supported country is checked against that country', () => {
    const r = norm('+52 55 1234 5678', 'BR');
    assert.equal(r.ok, true); assert.equal(r.country, 'MX'); assert.ok(r.warnings.includes('country_differs'));
    assert.equal(norm('+52 55 1234 567', 'BR').ok, false);
});

test('reasons are stable codes the setup form can translate', () => {
    assert.equal(norm('', 'BR').reason, 'empty');
    assert.equal(norm('abc', 'BR').reason, 'bad_chars');
    assert.equal(norm('11 9123', 'BR').reason, 'too_short');
    assert.equal(norm('11 91234 56789 0', 'BR').reason, 'too_long');
    assert.equal(norm('11 91234-5678', 'ZZ').reason, 'unsupported_country');
    assert.equal(norm(null, 'BR').reason, 'empty');
    assert.equal(norm({}, 'BR').reason, 'empty');
});

test('the country table lists every pack country with its dial code', () => {
    const t = plain(hooks.phone.COUNTRIES);
    for (const c of ['MX', 'CO', 'AR', 'CL', 'PE', 'BR', 'IN', 'ID', 'EG', 'SA', 'AE', 'MA', 'TR', 'VN', 'PK', 'KE', 'NG', 'PH']) assert.ok(t[c] && t[c].cc, c);
    assert.equal(t.BR.cc, '55'); assert.equal(t.EG.cc, '20'); assert.equal(t.NG.cc, '234');
});

// ---------------------------------------------------------------- S6: Argentina 15, Mexico old prefixes, pasted characters
test('AR: the domestic mobile form with 15 becomes the +54 9 form (area code 2, 3 or 4 digits)', () => {
    for (const [input, digits] of [['011 15 5555-1234', '5491155551234'], ['0351 15 612 3456', '5493516123456'], ['(02966) 15 612-345', '5492966612345'], ['11 15 5555 1234', '5491155551234']]) {
        const r = norm(input, 'AR');
        assert.equal(r.ok, true, input + JSON.stringify(r));
        assert.equal(r.digits, digits, input);
        assert.ok(r.warnings.includes('mobile_prefix_unverified'));
    }
    assert.equal(norm('011 15 5555-123', 'AR').ok, false);
});

test('MX: the abolished mobile prefixes 044/045 and the 01 long-distance prefix are dropped, with a warning', () => {
    for (const input of ['044 55 1234 5678', '045 55 1234 5678', '01 55 1234 5678', '(044) 55-1234-5678']) {
        const r = norm(input, 'MX');
        assert.equal(r.ok, true, input); assert.equal(r.digits, '525512345678', input);
        assert.ok(r.warnings.includes('legacy_prefix_dropped'));
    }
    assert.equal(norm('044 55 1234 567', 'MX').ok, false);
});

test('pasted characters are cleaned: direction marks, zero-width characters, en dashes, Arabic and Devanagari digits, full-width forms', () => {
    const LRM = String.fromCharCode(0x200e), PDF = String.fromCharCode(0x202c), LRE = String.fromCharCode(0x202a), ALM = String.fromCharCode(0x061c), ZW = String.fromCharCode(0x200b), EN = String.fromCharCode(0x2013), NBH = String.fromCharCode(0x2011), FWP = String.fromCharCode(0xff0b);
    const arab = (d) => d.replace(/\d/g, (x) => String.fromCharCode(0x660 + Number(x)));
    const ext = (d) => d.replace(/\d/g, (x) => String.fromCharCode(0x6f0 + Number(x)));
    const deva = (d) => d.replace(/\d/g, (x) => String.fromCharCode(0x966 + Number(x)));
    const full = (d) => d.replace(/\d/g, (x) => String.fromCharCode(0xff10 + Number(x)));
    assert.equal(norm(`${LRE}+52 1 55 1234 5678${PDF}`, 'MX').digits, '5215512345678');
    assert.equal(norm(`${LRM}+91${LRM} 91234${EN}56789`, 'IN').digits, '919123456789');
    assert.equal(norm(`+966${ZW} 50 123 4567${ALM}`, 'SA').digits, '966501234567');
    assert.equal(norm(`+91 91234${NBH}56789`, 'IN').digits, '919123456789');
    assert.equal(norm(arab('0501234567'), 'SA').digits, '966501234567');
    assert.equal(norm('+' + ext('966501234567'), 'SA').digits, '966501234567');
    assert.equal(norm(deva('9123456789'), 'IN').digits, '919123456789');
    assert.equal(norm(FWP + full('919123456789'), 'IN').digits, '919123456789');
    assert.equal(norm('abc' + arab('1'), 'IN').reason, 'bad_chars');
});

test('country codes are matched in upper case and unknown names never reach Object.prototype', () => {
    assert.equal(norm('11 91234-5678', 'br').digits, '5511912345678');
    assert.equal(norm('11 91234-5678', '__proto__').reason, 'unsupported_country');
    assert.equal(norm('11 91234-5678', 'constructor').reason, 'unsupported_country');
    assert.equal(norm('+55 11 91234-5678', 'toString').digits, '5511912345678');
    assert.equal(norm('11 91234-5678', 42).reason, 'country_required');
});

test('a number with no plus and no country is refused, even when it is only digits', () => {
    for (const x of ['9876543210', '5511912345678', '98765 43210']) assert.equal(norm(x, null).reason, 'country_required', x);
});

test('joiners and non-joiners inside a number are removed, so they never change a digit (mutant: ZWJ/ZWNJ no longer stripped)', () => {
    const ZWJ = String.fromCharCode(0x200d), ZWNJ = String.fromCharCode(0x200c);
    assert.equal(norm(`+52${ZWJ}55${ZWNJ}1234${ZWJ}5678`, 'MX').digits, '525512345678');
    assert.equal(norm(`${ZWNJ}+52 55 1234 5678`, 'MX').digits, '525512345678');
    const arab = '٠٥٠' + ZWJ + '١٢٣' + ZWNJ + '٤٥٦٧';
    assert.equal(norm(arab, 'SA').digits, '966501234567');
});
