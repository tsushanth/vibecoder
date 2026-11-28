import test from 'node:test';
import assert from 'node:assert/strict';
import { normalizeLocale, localeFromAcceptLanguage, localeFromRequest, countryFromRequest, clientContext, localeLanguage } from '../../lib/clientContext.js';

test('locales are normalised to BCP-47 casing, underscores accepted', () => {
    assert.equal(normalizeLocale('en_us'), 'en-US');
    assert.equal(normalizeLocale('PT-br'), 'pt-BR');
    assert.equal(normalizeLocale('zh-hant-tw'), 'zh-Hant-TW');
    assert.equal(normalizeLocale('es-419'), 'es-419');
    assert.equal(normalizeLocale('fil'), 'fil');
    assert.equal(normalizeLocale(' ru '), 'ru');
});

test('anything that is not a plain language[-script][-region] tag is refused', () => {
    for (const bad of ['', 'e', 'english', 'en-US-u-ca-gregorian', 'en-x-private', 'und', '*', 'en-US-POSIX', 'a'.repeat(80), 'en US', "en';drop table users;--", null, undefined, 5, {}, ['en']]) {
        assert.equal(normalizeLocale(bad), null, String(bad));
    }
});

test('Accept-Language: highest q wins, first on a tie, wildcard and q=0 skipped', () => {
    assert.equal(localeFromAcceptLanguage('fr-CH, fr;q=0.9, en;q=0.8, de;q=0.7, *;q=0.5'), 'fr-CH');
    assert.equal(localeFromAcceptLanguage('en;q=0.5, es-MX;q=0.9'), 'es-MX');
    assert.equal(localeFromAcceptLanguage('*, de-AT'), 'de-AT');
    assert.equal(localeFromAcceptLanguage('xx;q=0, pt-BR;q=0.1'), 'pt-BR');
    assert.equal(localeFromAcceptLanguage('*'), null);
    assert.equal(localeFromAcceptLanguage(''), null);
    assert.equal(localeFromAcceptLanguage('x'.repeat(600)), null);
});

test('request locale: the app field wins, then the header, then Accept-Language', () => {
    const h = { 'x-app-locale': 'ru_RU', 'accept-language': 'en-US' };
    assert.equal(localeFromRequest({ body: { locale: 'pt-BR' }, headers: h }), 'pt-BR');
    assert.equal(localeFromRequest({ body: {}, headers: h }), 'ru-RU');
    assert.equal(localeFromRequest({ body: undefined, headers: { 'accept-language': 'en-US,en;q=0.9' } }), 'en-US');
    assert.equal(localeFromRequest({ body: { locale: 'garbage!!' }, headers: {} }), null);
    assert.equal(localeFromRequest({}), null);
    assert.equal(localeFromRequest(undefined), null);
});

test('country: only a two-letter code from an edge header; unknown, Tor and proxies are dropped; never the IP', () => {
    assert.equal(countryFromRequest({ headers: { 'cf-ipcountry': 'br' } }, {}), 'BR');
    assert.equal(countryFromRequest({ headers: { 'cloudfront-viewer-country': 'IN' } }, {}), 'IN');
    for (const v of ['XX', 'T1', 'A1', 'ZZ', 'EU', 'USA', '1', '', 'U S', '203.0.113.9']) assert.equal(countryFromRequest({ headers: { 'cf-ipcountry': v } }, {}), null, v);
    assert.equal(countryFromRequest({ headers: { 'fly-client-ip': '203.0.113.9', 'x-forwarded-for': '203.0.113.9' } }, {}), null);
    assert.equal(countryFromRequest({ headers: { 'cf-ipcountry': ['FR', 'DE'] } }, {}), 'FR');
    assert.equal(countryFromRequest({}, {}), null);
});

test('COUNTRY_HEADER adds one more trusted header, tried first, and must be a plain header name', () => {
    const req = { headers: { 'x-edge-country': 'jp', 'cf-ipcountry': 'US' } };
    assert.equal(countryFromRequest(req, { COUNTRY_HEADER: 'X-Edge-Country' }), 'JP');
    assert.equal(countryFromRequest(req, { COUNTRY_HEADER: 'bad header!' }), 'US');
});

test('clientContext never carries an IP, and localeLanguage splits the tag', () => {
    const c = clientContext({ headers: { 'cf-ipcountry': 'DE', 'x-forwarded-for': '203.0.113.9', 'accept-language': 'de-DE' }, ip: '203.0.113.9' }, {});
    assert.deepEqual(c, { locale: 'de-DE', country: 'DE' });
    assert.equal(localeLanguage('pt-BR'), 'pt');
    assert.equal(localeLanguage(null), null);
});
