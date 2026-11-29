import test from 'node:test';
import assert from 'node:assert/strict';
import { normalizeEmail, isGeneralBusinessAddress, extractEmails, hashAddress, generalRank } from '../address.js';
import { MK } from './fakes.mjs';

test('normalizeEmail accepts ordinary addresses, lowercases and trims, and rejects everything malformed', () => {
    assert.equal(normalizeEmail('  Info@Example.COM '), 'info@example.com');
    for (const bad of ['', 'a', 'a@b', 'a@@b.co', 'a b@x.co', '<a@x.co>', 'a@x..co', '.a@x.co', 'a.@x.co', 'a@-x.co', 'a@x.c', 'a@x.123', 'a,b@x.co', 'a@x.co;b@y.co', 'x'.repeat(65) + '@x.co', null, undefined, 5, {}]) assert.equal(normalizeEmail(bad), null, String(bad));
    assert.equal(normalizeEmail(`${'a'.repeat(60)}@${'b'.repeat(63)}.${'c'.repeat(63)}.${'d'.repeat(63)}.${'e'.repeat(63)}.com`), null); // over 254 characters
});

test('only role mailboxes on the business\'s own domain count as a general business address', () => {
    assert.equal(isGeneralBusinessAddress('info@example.com', 'example.com'), true);
    assert.equal(isGeneralBusinessAddress('Contact@Example.com', 'www.example.com'), true);
    assert.equal(isGeneralBusinessAddress('hello@shop.example.com', 'example.com'), true);          // a subdomain of the site's host
    for (const [a, h] of [['jane.smith@example.com', 'example.com'], ['jane@example.com', 'example.com'], ['j@example.com', 'example.com'], ['info@gmail.com', 'example.com'],
        ['info@example.com.evil.test', 'example.com'], ['info@notexample.com', 'example.com'], ['info@example.com', 'shop.example.com'], ['info@co.nz', 'x.co.nz'], ['info@example.com', ''], ['nope', 'example.com']]) {
        assert.equal(isGeneralBusinessAddress(a, h), false, `${a} on ${h}`);
    }
});

test('extractEmails reads mailto links and visible text, decodes entity-encoded @ and drops file-like strings', () => {
    const page = '<a href="mailto:Info@Example.com?subject=Hi">mail</a> contact&#64;example.com <img src="logo@2x.png"> hello&commat;example.com x@y.test.';
    assert.deepEqual(extractEmails(page).sort(), ['contact@example.com', 'hello@example.com', 'info@example.com', 'x@y.test']);
    assert.deepEqual(extractEmails('no addresses here'), []);
    assert.deepEqual(extractEmails(undefined), []);
    assert.deepEqual(extractEmails('info [at] example.com'), []); // obfuscation is not decoded on purpose
});

test('preference order puts info and contact first', () => {
    assert.ok(generalRank('info') < generalRank('contact') && generalRank('contact') < generalRank('sales'));
});

test('hashAddress is a keyed, stable, case-insensitive hash that never contains the address', () => {
    const h = hashAddress(MK, 'Info@Example.com');
    assert.match(h, /^[0-9a-f]{64}$/);
    assert.equal(h, hashAddress(MK, ' info@example.com '));
    assert.notEqual(h, hashAddress('cd'.repeat(32), 'info@example.com'));
    assert.equal(h.includes('info'), false);
    assert.equal(hashAddress(MK, 'not an address'), null);
    assert.throws(() => hashAddress('short', 'info@example.com'));
});
