import '../helpers/env.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { splitDomain as splitFromSuffix, recordKind, isKnownMultiLabelSuffix } from '../../services/domainSuffix.mjs';
import { splitDomain, buildDnsGuide } from '../../services/domainDns.js';

// name, root domain, host part (what goes in the DNS "Name" field), root or subdomain
const CASES = [
    ['example.com', 'example.com', '@', 'root'],
    ['www.example.com', 'example.com', 'www', 'subdomain'],
    ['app.dev.example.com', 'example.com', 'app.dev', 'subdomain'],
    ['a.b.c.example.org', 'example.org', 'a.b.c', 'subdomain'],
    ['example.co.uk', 'example.co.uk', '@', 'root'],
    ['www.example.co.uk', 'example.co.uk', 'www', 'subdomain'],
    ['app.dev.example.co.uk', 'example.co.uk', 'app.dev', 'subdomain'],
    ['example.org.uk', 'example.org.uk', '@', 'root'],
    ['shop.example.com.au', 'example.com.au', 'shop', 'subdomain'],
    ['example.net.au', 'example.net.au', '@', 'root'],
    ['example.org.au', 'example.org.au', '@', 'root'],
    ['school.example.edu.au', 'example.edu.au', 'school', 'subdomain'],
    ['example.edu.au', 'example.edu.au', '@', 'root'],
    ['example.co.nz', 'example.co.nz', '@', 'root'],
    ['www.example.org.nz', 'example.org.nz', 'www', 'subdomain'],
    ['example.co.za', 'example.co.za', '@', 'root'],
    ['www.example.org.za', 'example.org.za', 'www', 'subdomain'],
    ['example.com.br', 'example.com.br', '@', 'root'],
    ['loja.example.com.br', 'example.com.br', 'loja', 'subdomain'],
    ['example.com.mx', 'example.com.mx', '@', 'root'],
    ['tienda.example.com.ar', 'example.com.ar', 'tienda', 'subdomain'],
    ['mybrand.com.ru', 'mybrand.com.ru', '@', 'root'],
    ['www.mybrand.com.ru', 'mybrand.com.ru', 'www', 'subdomain'],
    ['mybrand.com.es', 'mybrand.com.es', '@', 'root'],
    ['example.co.in', 'example.co.in', '@', 'root'],
    ['www.example.co.jp', 'example.co.jp', 'www', 'subdomain'],
    ['example.com.tr', 'example.com.tr', '@', 'root'],
    ['example.com.cn', 'example.com.cn', '@', 'root'],
    ['example.com.pt', 'example.com.pt', '@', 'root'],
    ['example.co.at', 'example.co.at', '@', 'root'],
    ['example.gen.nz', 'example.gen.nz', '@', 'root'],
    // One-label endings, including ones that look like second-level words but are the real ending.
    ['example.co', 'example.co', '@', 'root'],
    ['www.example.co', 'example.co', 'www', 'subdomain'],
    ['example.io', 'example.io', '@', 'root'],
    ['api.example.io', 'example.io', 'api', 'subdomain'],
    ['example.de', 'example.de', '@', 'root'],
    ['www.example.uk', 'example.uk', 'www', 'subdomain'],
    // A second-level word used as an ordinary registered name is still the root domain label.
    ['co.example.com', 'example.com', 'co', 'subdomain'],
    // Case and a trailing dot do not matter.
    ['WWW.Example.CO.UK.', 'example.co.uk', 'www', 'subdomain'],
];

test('splitDomain: table of root vs subdomain, deep names and multi-label endings', () => {
    for (const [name, apex, host, kind] of CASES) {
        const got = splitFromSuffix(name);
        assert.equal(got.apex, apex, `${name}: root domain`);
        assert.equal(got.host, host, `${name}: host part`);
        assert.equal(got.isApex, kind === 'root', `${name}: root vs subdomain`);
        assert.equal(recordKind(name).kind, kind, `${name}: record kind`);
    }
});

test('the required endings are all in the table', () => {
    const required = ['co.uk', 'org.uk', 'com.au', 'net.au', 'org.au', 'edu.au', 'co.nz', 'org.nz', 'co.za', 'com.br', 'com.mx',
        'com.ar', 'com.ru', 'com.es', 'co.in', 'co.jp', 'com.tr', 'com.cn'];
    for (const s of required) assert.equal(isKnownMultiLabelSuffix(s), true, s);
    for (const s of ['com', 'uk', 'io', 'example.co.uk']) assert.equal(isKnownMultiLabelSuffix(s), false, s);
});

test('the server helper in domainDns uses the same single implementation', () => {
    for (const [name, apex, host, kind] of CASES) {
        const got = splitDomain(name);
        assert.equal(got.apex, apex, name);
        assert.equal(got.host, host, name);
        assert.equal(got.isApex, kind === 'root', name);
    }
});

test('record guidance: roots get A/AAAA (no CNAME), every subdomain depth gets one CNAME with the full host part', () => {
    const base = { cnameTarget: 'my-app.vibebuild.cc', a: ['66.241.125.51'], aaaa: ['2a09:8280:1::117:24da:0'], txtName: 'x', txtValue: 't' };
    for (const [name, , host, kind] of CASES) {
        const g = buildDnsGuide({ domain: name, ...base });
        assert.equal(g.kind, kind, name);
        if (kind === 'root') {
            assert.ok(g.recommended.every((r) => r.type === 'A' || r.type === 'AAAA'), `${name}: root takes A/AAAA`);
            assert.ok(g.recommended.every((r) => r.host === '@'), name);
        } else {
            assert.deepEqual(g.recommended.map((r) => [r.type, r.host, r.value]), [['CNAME', host, 'my-app.vibebuild.cc']], name);
        }
    }
});

test('the web copy of the suffix module is byte-for-byte the same file', (t) => {
    const web = fileURLToPath(new URL('../../../web/src/lib/domainSuffix.mjs', import.meta.url));
    if (!fs.existsSync(web)) return t.skip('web/ is not part of this checkout');
    const here = fileURLToPath(new URL('../../services/domainSuffix.mjs', import.meta.url));
    assert.equal(fs.readFileSync(web, 'utf8'), fs.readFileSync(here, 'utf8'));
});
