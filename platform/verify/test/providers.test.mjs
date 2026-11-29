import test from 'node:test';
import assert from 'node:assert/strict';
import { createEmailVerifier, createSearchProvider, createProviders, ProviderError } from '../providers.js';
import { fakeFetch } from './fakes.mjs';

const FAKE_KEY = 'test-key-not-real-0001';
const json = (status, obj) => ({ status, body: JSON.stringify(obj), headers: { 'content-type': 'application/json' } });
const rejectsWith = (p, code) => assert.rejects(p, (e) => e instanceof ProviderError && e.code === code && !e.message.includes(FAKE_KEY));

test('the adapters refuse to be built without a key (the factory simply builds none)', async () => {
    assert.throws(() => createEmailVerifier({ apiKey: '' }));
    assert.throws(() => createSearchProvider({}));
    const p = createProviders({ secrets: {}, fetchImpl: () => { throw new Error('must not be called'); } });
    assert.deepEqual(p, { verifier: null, searcher: null });
    const both = createProviders({ secrets: { emailKey: FAKE_KEY, searchKey: FAKE_KEY }, fetchImpl: fakeFetch() });
    assert.ok(both.verifier.name && both.searcher.name);
    const urls = createProviders({ secrets: { emailKey: FAKE_KEY, searchKey: FAKE_KEY }, fetchImpl: async (u) => { urls.seen.push(String(u)); return new Response(JSON.stringify({ result: 'ok', results: [] }), { status: 200 }); }, baseUrls: { email: 'https://verifier.example.test', search: 'https://search.example.test' } });
    urls.seen = []; assert.deepEqual(await urls.verifier.verify('a@example.com'), { result: 'ok' }); await urls.searcher.search({ query: 'q' });
    assert.deepEqual(urls.seen.map((u) => new URL(u).origin), ['https://verifier.example.test', 'https://search.example.test']);
});

test('email verifier: GET to the provider host with the key and the address, result passed through, redirects never followed', async () => {
    const f = async (url, init) => { f.seen = { url: String(url), init }; return new Response(JSON.stringify({ result: 'Catch_All', quality: 'risky' }), { status: 200, headers: { 'content-type': 'application/json' } }); };
    const v = createEmailVerifier({ apiKey: FAKE_KEY, fetchImpl: f, baseUrl: 'https://verifier.example.test' });
    assert.deepEqual(await v.verify('info@example.com'), { result: 'catch_all' });
    const u = new URL(f.seen.url);
    assert.equal(u.origin, 'https://verifier.example.test'); assert.equal(u.pathname, '/api/v3/');
    assert.equal(u.searchParams.get('email'), 'info@example.com'); assert.equal(u.searchParams.get('api'), FAKE_KEY);
    assert.equal(f.seen.init.method, 'GET'); assert.equal(f.seen.init.redirect, 'manual');
});

test('email verifier failures become short ProviderError codes with no vendor text, URL or key', async () => {
    const mk = (res) => createEmailVerifier({ apiKey: FAKE_KEY, fetchImpl: async () => res });
    await rejectsWith(mk(new Response('x', { status: 401 })).verify('a@example.com'), 'auth');
    await rejectsWith(mk(new Response('x', { status: 402 })).verify('a@example.com'), 'credits');
    await rejectsWith(mk(new Response('x', { status: 429 })).verify('a@example.com'), 'rate_limited');
    await rejectsWith(mk(new Response('x', { status: 503 })).verify('a@example.com'), 'http_5xx');
    await rejectsWith(mk(new Response('x', { status: 302, headers: { location: 'https://evil.test/' } })).verify('a@example.com'), 'http_4xx');
    await rejectsWith(mk(new Response('not json', { status: 200 })).verify('a@example.com'), 'bad_response');
    await rejectsWith(mk(new Response(JSON.stringify({ result: 'weird' }), { status: 200 })).verify('a@example.com'), 'bad_response');
    await rejectsWith(mk(new Response(JSON.stringify({ error: 'Invalid API key', result: 'error' }), { status: 200 })).verify('a@example.com'), 'provider_reported_error');
    await rejectsWith(createEmailVerifier({ apiKey: FAKE_KEY, fetchImpl: async () => { throw new TypeError(`fetch failed for ?api=${FAKE_KEY}`); } }).verify('a@example.com'), 'network');
    const slow = createEmailVerifier({ apiKey: FAKE_KEY, timeoutMs: 20, fetchImpl: (url, init) => new Promise((_, rej) => init.signal.addEventListener('abort', () => rej(Object.assign(new Error('aborted'), { name: 'AbortError' })))) });
    await rejectsWith(slow.verify('a@example.com'), 'timeout');
});

test('search provider: POST /search with the key in a header, bounded options, results trimmed to url/title/text', async () => {
    let seen;
    const f = async (url, init) => { seen = { url: String(url), init, body: JSON.parse(init.body) }; return new Response(JSON.stringify({ results: [{ url: 'https://acme.example.com/', title: 'Acme', text: 'hi', extra: 'dropped' }, { title: 'no url' }] }), { status: 200, headers: { 'content-type': 'application/json' } }); };
    const s = createSearchProvider({ apiKey: FAKE_KEY, fetchImpl: f, baseUrl: 'https://search.example.test' });
    const out = await s.search({ query: 'Acme Gym NZ', numResults: 99, includeDomains: ['acme.example.com'], withText: true });
    assert.deepEqual(out, [{ url: 'https://acme.example.com/', title: 'Acme', text: 'hi' }]);
    assert.equal(seen.url, 'https://search.example.test/search'); assert.equal(seen.init.method, 'POST');
    assert.equal(seen.init.headers['x-api-key'], FAKE_KEY);
    assert.equal(seen.body.numResults, 10); assert.deepEqual(seen.body.includeDomains, ['acme.example.com']); assert.ok(seen.body.contents.text);
    assert.equal(JSON.stringify(seen.body).includes(FAKE_KEY), false);
    await s.search({ query: 'x' }); assert.equal(seen.body.contents, undefined);
});

test('search provider failures are short codes too', async () => {
    const mk = (res) => createSearchProvider({ apiKey: FAKE_KEY, fetchImpl: async () => res });
    await rejectsWith(mk(new Response('x', { status: 401 })).search({ query: 'q' }), 'auth');
    await rejectsWith(mk(new Response(JSON.stringify({ nope: 1 }), { status: 200 })).search({ query: 'q' }), 'bad_response');
    await rejectsWith(mk(new Response('x', { status: 500 })).search({ query: 'q' }), 'http_5xx');
});
