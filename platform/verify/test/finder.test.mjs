import test from 'node:test';
import assert from 'node:assert/strict';
import { createFinder, validateFindInput, MAX_VERIFIES_PER_FIND } from '../finder.js';
import { createCrawler, createHostPacer } from '../crawler.js';
import { fakeFetch, fakeVerifier, fakeSearcher, publicResolve, html, ProviderError } from './fakes.mjs';

const ROBOTS = { 'https://acme.example.com/robots.txt': { status: 404 } };
function setup({ pages = {}, verifier = fakeVerifier(), searcher = fakeSearcher(() => []), isSuppressed } = {}) {
    const fetchImpl = fakeFetch({ ...ROBOTS, ...pages });
    const crawler = createCrawler({ fetchImpl, resolve: publicResolve, pacer: createHostPacer({ sleep: async () => {} }) });
    const find = createFinder({ searcher, verifier, crawler, resolve: publicResolve, isSuppressed });
    return { find, fetchImpl, verifier, searcher };
}
const BIZ = { business: 'Acme Gym', country: 'NZ', website: 'https://acme.example.com' };
const home = (inner) => ({ 'https://acme.example.com/': { body: html(inner) } });

test('input: business and country are required and bounded, website must be a clean URL, nothing personal-looking is accepted as a business', () => {
    assert.deepEqual(validateFindInput({ business: ' Acme  Gym ', country: 'nz', website: 'acme.example.com/path?x=1#y' }), { ok: true, business: 'Acme Gym', country: 'nz', website: 'https://acme.example.com/' });
    for (const bad of [null, [], 'x', {}, { business: 'A', country: 'NZ' }, { business: 'Acme', country: '' }, { business: 'Acme', country: 'N1' }, { business: 'x'.repeat(121), country: 'NZ' },
        { business: 'jane@acme.example.com', country: 'NZ' }, { business: 'Acme\nGym', country: 'NZ' }, { business: 'Acme', country: 'NZ', website: 'ftp://x.test' }, { business: 'Acme', country: 'NZ', website: 5 }, { business: 'Acme', country: 'NZ', website: 'https://' }]) {
        assert.equal(validateFindInput(bad).ok, false, JSON.stringify(bad));
    }
});

test('a published general address on the given site is verified and returned with the page it came from', async () => {
    const t = setup({ pages: home('<p>Email <a href="mailto:Info@Acme.Example.com">us</a></p>') });
    const r = await t.find(BIZ);
    assert.deepEqual({ ...r, calls: undefined }, { address: 'info@acme.example.com', source_url: 'https://acme.example.com/', verdict: 'ok', reason: 'deliverable', calls: undefined });
    assert.deepEqual(r.calls, { search: 0, verify: 1, pages: 1 });
    assert.deepEqual(t.verifier.calls, ['info@acme.example.com']);
    assert.equal(t.searcher.calls.length, 0, 'no search is made when the site is known and has an address');
});

test('without a website the best matching organic result is used and directories and social pages are skipped', async () => {
    const searcher = fakeSearcher(({ withText }) => (withText ? [] : [{ url: 'https://www.facebook.com/acmegym', title: 'Acme Gym' }, { url: 'https://www.yelp.com/biz/acme-gym', title: 'Acme Gym - Yelp' }, { url: 'https://acme.example.com/about', title: 'Acme Gym | Home' }]));
    const t = setup({ searcher, pages: home('contact@acme.example.com') });
    const r = await t.find({ business: 'Acme Gym', country: 'NZ' });
    assert.equal(r.verdict, 'ok'); assert.equal(r.address, 'contact@acme.example.com');
    assert.deepEqual(r.calls, { search: 1, verify: 1, pages: 1 });
    assert.equal(searcher.calls[0].query, 'Acme Gym NZ');
    assert.equal(t.fetchImpl.log.some((x) => x.url.includes('facebook') || x.url.includes('yelp')), false);
});

test('a search result that does not look like the business is not crawled', async () => {
    const searcher = fakeSearcher(() => [{ url: 'https://totally-different.example.net/', title: 'Something else entirely' }]);
    const t = setup({ searcher });
    const r = await t.find({ business: 'Acme Gym', country: 'NZ' });
    assert.equal(r.reason, 'site_not_found'); assert.equal(r.address, null); assert.equal(r.verdict, 'unknown');
    assert.equal(t.fetchImpl.log.length, 0);
});

test('the address is found on a contact page linked from the home page (same site only, at most 3 extra pages)', async () => {
    const t = setup({ pages: { ...home('<a href="/pricing">p</a><a href="/contact-us">Contact</a><a href="https://other.test/contact">x</a><a href="/about">a</a>'), 'https://acme.example.com/contact-us': { body: html('hello@acme.example.com') } } });
    const r = await t.find(BIZ);
    assert.equal(r.address, 'hello@acme.example.com'); assert.equal(r.source_url, 'https://acme.example.com/contact-us');
    assert.equal(t.fetchImpl.log.some((x) => x.url.includes('other.test')), false);
    assert.equal(t.fetchImpl.log.some((x) => x.url.endsWith('/pricing')), false);
});

test('NO PERSONAL NAMES and NO GUESSING: a personal address is never returned and no address is ever constructed', async () => {
    const t = setup({ pages: home('Contact Jane: jane.smith@acme.example.com or sales rep bob@acme.example.com') });
    const r = await t.find(BIZ);
    assert.equal(r.address, null); assert.equal(r.reason, 'no_general_address_published');
    assert.deepEqual(t.verifier.calls, [], 'the verifier was never asked about anything, in particular not about info@ or contact@ on that domain');
});

test('only the business\'s own domain: a gmail address or a partner domain is ignored', async () => {
    const t = setup({ pages: home('info@gmail.com info@partner.test <a href="mailto:contact@acme.example.com.evil.test">x</a>') });
    const r = await t.find(BIZ);
    assert.equal(r.address, null); assert.deepEqual(t.verifier.calls, []);
});

test('when the site shows nothing the search provider is asked about THAT domain only, and only its own pages count', async () => {
    const searcher = fakeSearcher(({ withText, includeDomains }) => {
        assert.equal(withText, true); assert.deepEqual(includeDomains, ['acme.example.com']);
        return [{ url: 'https://acme.example.com/team', title: 't', text: 'Write to enquiries@acme.example.com' }, { url: 'https://directory.test/acme', title: 'd', text: 'info@acme.example.com' }];
    });
    const t = setup({ searcher, pages: home('no address on this page') });
    const r = await t.find(BIZ);
    assert.equal(r.address, 'enquiries@acme.example.com'); assert.equal(r.source_url, 'https://acme.example.com/team');
    assert.deepEqual(r.calls, { search: 1, verify: 1, pages: 1 });
});

test('verification order and limits: best role first, at most 3 verifier calls, ok beats risky, risky returned only if nothing is ok', async () => {
    const page = home('sales@acme.example.com support@acme.example.com office@acme.example.com info@acme.example.com team@acme.example.com');
    let t = setup({ pages: page, verifier: fakeVerifier({ 'info@acme.example.com': 'invalid', 'office@acme.example.com': 'catch_all', 'sales@acme.example.com': 'ok' }) });
    let r = await t.find(BIZ);
    assert.deepEqual(t.verifier.calls, ['info@acme.example.com', 'office@acme.example.com', 'sales@acme.example.com']); // rank order, capped at 3
    assert.equal(r.verdict, 'ok'); assert.equal(r.address, 'sales@acme.example.com'); assert.equal(r.calls.verify, MAX_VERIFIES_PER_FIND);
    t = setup({ pages: page, verifier: fakeVerifier({}, 'catch_all') });
    r = await t.find(BIZ);
    assert.equal(r.verdict, 'risky'); assert.equal(r.address, 'info@acme.example.com'); assert.equal(t.verifier.calls.length, 3);
    t = setup({ pages: page, verifier: fakeVerifier({}, 'invalid') });
    r = await t.find(BIZ);
    assert.equal(r.verdict, 'invalid'); assert.equal(r.address, null);
    t = setup({ pages: page, verifier: fakeVerifier({}, 'unknown') });
    r = await t.find(BIZ);
    assert.equal(r.verdict, 'unknown'); assert.equal(r.reason, 'could_not_verify');
});

test('suppressed addresses are skipped without a verifier call', async () => {
    const t = setup({ pages: home('info@acme.example.com contact@acme.example.com'), isSuppressed: async (a) => a === 'info@acme.example.com' });
    const r = await t.find(BIZ);
    assert.equal(r.address, 'contact@acme.example.com'); assert.deepEqual(t.verifier.calls, ['contact@acme.example.com']);
});

test('private and internal websites are refused before any request', async () => {
    for (const website of ['https://127.0.0.1/', 'https://10.0.0.5', 'https://169.254.169.254/', 'https://localhost']) {
        const t = setup();
        const r = await t.find({ ...BIZ, website });
        assert.equal(r.reason, 'blocked_host', website); assert.equal(t.fetchImpl.log.length, 0); assert.equal(t.searcher.calls.length, 0);
    }
});

test('robots.txt that forbids the site: nothing is read, only the search provider is tried', async () => {
    const t = setup({ pages: { 'https://acme.example.com/robots.txt': { body: 'User-agent: *\nDisallow: /' }, ...home('info@acme.example.com') } });
    const r = await t.find(BIZ);
    assert.equal(r.address, null); assert.equal(r.reason, 'site_unreachable');
    assert.equal(t.fetchImpl.log.some((x) => x.url === 'https://acme.example.com/'), false);
});

test('provider failures: the first failing call throws (the service turns it into "unknown"), a later one keeps what was found', async () => {
    const boom = new ProviderError('timeout');
    let t = setup({ pages: home('info@acme.example.com'), verifier: fakeVerifier({ 'info@acme.example.com': boom }) });
    await assert.rejects(() => t.find(BIZ), (e) => e === boom);
    t = setup({ pages: home('info@acme.example.com office@acme.example.com'), verifier: fakeVerifier({ 'info@acme.example.com': 'catch_all', 'office@acme.example.com': boom }) });
    const r = await t.find(BIZ); assert.equal(r.verdict, 'risky'); assert.equal(r.address, 'info@acme.example.com');
    t = setup({ searcher: fakeSearcher(() => boom) });
    await assert.rejects(() => t.find({ business: 'Acme Gym', country: 'NZ' }), (e) => e === boom);
});

test('S-5: contact links to another host, or on another scheme, are never followed, even when that is the only link and it holds an address', async () => {
    const t = setup({ pages: { ...home('<a href="https://other.test/contact">c</a> <a href="http://acme.example.com/contact">c2</a> <a href="//evil.test/about">a</a> <a href="https://acme.example.org/contact">org</a>'), 'https://other.test/contact': { body: html('info@acme.example.com') }, 'https://acme.example.org/contact': { body: html('info@acme.example.com') } } });
    const r = await t.find(BIZ);
    assert.equal(r.address, null);
    const hit = t.fetchImpl.log.map((x) => new URL(x.url).host);
    assert.deepEqual([...new Set(hit)], ['acme.example.com'], `only the business's own host was requested: ${hit.join(',')}`);
    assert.equal(t.fetchImpl.log.some((x) => x.url.startsWith('http://')), false);
});

test('S-9: the finder never returns a source_url that is not https', async () => {
    const searcher = fakeSearcher(() => [{ url: 'http://acme.example.com/team', title: 't', text: 'info@acme.example.com' }, { url: 'javascript://acme.example.com/%0A', title: 't', text: 'contact@acme.example.com' }]);
    const t = setup({ searcher, pages: home('nothing') });
    const r = await t.find(BIZ);
    assert.equal(r.address, null); assert.deepEqual(t.verifier.calls, []);
});

test('M-5: the whole-find signal ends the find with reason "timeout" (and the calls so far are reported)', async () => {
    const ctrl = new AbortController(); ctrl.abort();
    const t = setup({ pages: home('info@acme.example.com') });
    const r = await t.find(BIZ, { signal: ctrl.signal });
    assert.equal(r.reason, 'timeout'); assert.equal(r.verdict, 'unknown'); assert.deepEqual(t.verifier.calls, []);
});

test('M-5: the find deadline is checked between verifications: a find that runs out of time stops asking the verifier (and keeps what it has)', async () => {
    const ctrl = new AbortController();
    const verifier = { calls: [], async verify(a) { this.calls.push(a); ctrl.abort(); return { result: 'catch_all' }; } };
    const t = setup({ pages: home('info@acme.example.com contact@acme.example.com office@acme.example.com'), verifier });
    const r = await t.find(BIZ, { signal: ctrl.signal });
    assert.deepEqual(verifier.calls, ['info@acme.example.com']); assert.equal(r.verdict, 'risky'); assert.equal(r.address, 'info@acme.example.com');
});
