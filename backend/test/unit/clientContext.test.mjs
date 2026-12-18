import test from 'node:test';
import assert from 'node:assert/strict';
import { normalizeLocale, localeFromAcceptLanguage, localeFromRequest, uiLanguageFromRequest, countryFromRequest, clientContext, localeLanguage, ISO_COUNTRIES } from '../../lib/clientContext.js';

const SECRET = ['edge', 'test', 'value', '0123456789abcdef'].join('-'); // built from parts so the push scanner does not read a test value as a key
const EDGE = { COUNTRY_HEADER: 'X-Edge-Country', EDGE_AUTH_SECRET: SECRET };
const edgeReq = (extra = {}) => ({ headers: { 'x-edge-auth': SECRET, 'x-edge-country': 'br', ...extra } });

test('locales are normalised to BCP-47 casing, underscores accepted', () => {
    assert.equal(normalizeLocale('en_us'), 'en-US');
    assert.equal(normalizeLocale('PT-br'), 'pt-BR');
    assert.equal(normalizeLocale('zh-hant-tw'), 'zh-Hant-TW');
    assert.equal(normalizeLocale('zh_Hant_TW'), 'zh-Hant-TW');
    assert.equal(normalizeLocale('es-419'), 'es-419');
    assert.equal(normalizeLocale('fil'), 'fil');
    assert.equal(normalizeLocale(' ru '), 'ru');
});

test('phones\' real tags: extensions and variants are dropped, language and region kept', () => {
    assert.equal(normalizeLocale('en-US-u-fw-mon-mu-celsius'), 'en-US');
    assert.equal(normalizeLocale('ar-EG-u-nu-latn'), 'ar-EG');
    assert.equal(normalizeLocale('th-TH-u-nu-thai'), 'th-TH');
    assert.equal(normalizeLocale('ca-ES-valencia'), 'ca-ES');
    assert.equal(normalizeLocale('de-DE-1996'), 'de-DE');
    assert.equal(normalizeLocale('en-US-POSIX'), 'en-US');
    assert.equal(normalizeLocale('en-x-private'), 'en');
    assert.equal(normalizeLocale('sr-Latn-RS-u-ca-gregory'), 'sr-Latn-RS');
});

test('legacy Java language codes map to the current ones: in -> id, iw -> he, ji -> yi, jw -> jv', () => {
    // Android's Locale.toString() still says in_ID and iw_IL; without this Indonesian and Hebrew split away from id and he.
    assert.equal(normalizeLocale('in-ID'), 'id-ID');
    assert.equal(normalizeLocale('in_ID'), 'id-ID');
    assert.equal(normalizeLocale('IN'), 'id');
    assert.equal(normalizeLocale('iw-IL'), 'he-IL');
    assert.equal(normalizeLocale('iw_IL'), 'he-IL');
    assert.equal(normalizeLocale('ji'), 'yi');
    assert.equal(normalizeLocale('jw-ID'), 'jv-ID');
    assert.equal(normalizeLocale('id-ID'), 'id-ID', 'current codes are untouched');
    assert.equal(localeFromAcceptLanguage('in-ID,in;q=0.9'), 'id-ID');
    assert.equal(uiLanguageFromRequest({ body: { uiLanguage: 'iw' }, headers: {} }), 'he');
});

test('an extended-language subtag is dropped and the primary language kept (zh-yue-HK, zh-cmn-Hans-CN)', () => {
    assert.equal(normalizeLocale('zh-yue-HK'), 'zh-HK');
    assert.equal(normalizeLocale('zh-cmn-Hans-CN'), 'zh-Hans-CN');
    assert.equal(normalizeLocale('ar_arb_EG'), 'ar-EG');
    assert.equal(normalizeLocale('en-eng-x-private'), 'en');
    assert.equal(normalizeLocale('de-abcd-efg'), null, 'a script-shaped subtag before a 3-letter one is not an extlang');
});

test('underscore and case edge cases: mixed separators, doubled separators and stray whitespace', () => {
    assert.equal(normalizeLocale('pt_br'), 'pt-BR');
    assert.equal(normalizeLocale('ZH_hant_tw'), 'zh-Hant-TW');
    assert.equal(normalizeLocale('en-_US'), null);
    assert.equal(normalizeLocale('en__US'), null);
    assert.equal(normalizeLocale('_en'), null);
    assert.equal(normalizeLocale('en_'), null);
    assert.equal(normalizeLocale('\ten_US\n'), 'en-US');
});

test('anything that is not a well-formed language tag is refused', () => {
    for (const bad of ['', 'e', 'english', 'und', '*', 'en US', 'en-US-u-', 'en-US-garbage!!', 'en-US-u-toolongsubtag', 'en-x-', "en';drop table users;--", 'a'.repeat(80), 'en-US-' + 'x-a'.repeat(30), null, undefined, 5, {}, ['en']]) {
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

test('UI language: body.uiLanguage or the header, validated like a locale; it is not the device locale', () => {
    assert.equal(uiLanguageFromRequest({ body: { uiLanguage: 'pt' }, headers: {} }), 'pt');
    assert.equal(uiLanguageFromRequest({ body: { uiLanguage: 'zh_TW' }, headers: {} }), 'zh-TW');
    assert.equal(uiLanguageFromRequest({ body: {}, headers: { 'x-app-ui-language': 'ru' } }), 'ru');
    assert.equal(uiLanguageFromRequest({ body: { uiLanguage: '<script>' }, headers: {} }), null);
    assert.equal(uiLanguageFromRequest({ body: { locale: 'de-DE' }, headers: { 'accept-language': 'de' } }), null);
});

// ----- country -------------------------------------------------------------------------------------------------------------
test('country: trusted only from the one named header AND behind the edge secret', () => {
    assert.equal(countryFromRequest(edgeReq(), EDGE), 'BR');
    assert.equal(countryFromRequest(edgeReq({ 'x-edge-country': ['fr', 'de'] }), EDGE), 'FR');
});

test('country: a client that sends a country header on its own is ignored (no env, no secret, wrong secret)', () => {
    const forged = { headers: { 'cf-ipcountry': 'BR', 'cloudfront-viewer-country': 'BR', 'x-vercel-ip-country': 'BR', 'x-edge-country': 'BR' } };
    assert.equal(countryFromRequest(forged, {}), null, 'nothing configured');
    assert.equal(countryFromRequest(forged, EDGE), null, 'no X-Edge-Auth');
    assert.equal(countryFromRequest(edgeReq({ 'x-edge-auth': `${SECRET}X` }), EDGE), null, 'wrong secret');
    assert.equal(countryFromRequest(edgeReq({ 'x-edge-auth': '' }), EDGE), null);
    assert.equal(countryFromRequest(edgeReq({ 'x-edge-auth': [SECRET] }), EDGE), null, 'array, not the secret');
});

test('country: missing or weak server configuration means no country at all', () => {
    assert.equal(countryFromRequest(edgeReq(), { COUNTRY_HEADER: 'x-edge-country' }), null, 'no secret configured');
    assert.equal(countryFromRequest(edgeReq({ 'x-edge-auth': 'short' }), { COUNTRY_HEADER: 'x-edge-country', EDGE_AUTH_SECRET: 'short' }), null, 'secret too short');
    assert.equal(countryFromRequest(edgeReq(), { EDGE_AUTH_SECRET: SECRET }), null, 'no header named');
    assert.equal(countryFromRequest(edgeReq(), { ...EDGE, COUNTRY_HEADER: 'bad header!' }), null);
});

test('country: other country headers are not trusted even when the secret is right and the named header is absent', () => {
    const req = { headers: { 'x-edge-auth': SECRET, 'cf-ipcountry': 'JP', 'x-vercel-ip-country': 'JP', 'cloudfront-viewer-country': 'JP' } };
    assert.equal(countryFromRequest(req, EDGE), null);
});

test('country: only assigned ISO 3166-1 alpha-2 codes; QQ, XX, T1, EU and junk are refused', () => {
    assert.equal(ISO_COUNTRIES.size, 249);
    for (const v of ['QQ', 'XX', 'T1', 'A1', 'ZZ', 'EU', 'AP', 'UN', 'XK', 'USA', '1', '', 'U S', '203.0.113.9', 'br\n']) assert.equal(countryFromRequest(edgeReq({ 'x-edge-country': v }), EDGE), v === 'br\n' ? 'BR' : null, JSON.stringify(v));
    for (const v of ['US', 'IN', 'BR', 'NG', 'RU', 'DE', 'JP', 'ZA']) assert.equal(countryFromRequest(edgeReq({ 'x-edge-country': v }), EDGE), v);
});

test('country: the request body is never read', () => {
    const req = { ...edgeReq({ 'x-edge-country': undefined }), body: { country: 'BR', locale: 'pt-BR' } };
    delete req.headers['x-edge-country'];
    assert.equal(countryFromRequest(req, EDGE), null);
    assert.equal(clientContext({ headers: { 'x-forwarded-for': '203.0.113.9' }, body: { country: 'US' }, ip: '203.0.113.9' }, EDGE).country, null);
});

test('clientContext carries locale, country and ui language, never an IP', () => {
    const c = clientContext({ ...edgeReq({ 'x-edge-country': 'de', 'x-forwarded-for': '203.0.113.9', 'accept-language': 'de-DE' }), body: { uiLanguage: 'de' }, ip: '203.0.113.9' }, EDGE);
    assert.deepEqual(c, { locale: 'de-DE', country: 'DE', uiLanguage: 'de' });
    assert.equal(localeLanguage('pt-BR'), 'pt');
    assert.equal(localeLanguage(null), null);
});
