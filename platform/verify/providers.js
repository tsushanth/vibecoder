// The provider interfaces vibe.verify runs against, and the real adapters. Everything that talks to a vendor sits behind these two
// shapes so the primitive is fully testable with fakes (test/fakes.mjs) and never needs a real key in a test.
//
//   Verifier: { name, verify(address) -> Promise<{ result }> }
//       result is one of: ok | catch_all | disposable | invalid | unknown | error   (MillionVerifier's own vocabulary)
//   Searcher: { name, search({ query, numResults, includeDomains, withText }) -> Promise<[{ url, title, text }]> }
//
// An adapter that cannot get an answer throws ProviderError with a short code and NO vendor text, no URL and no key: callers turn it
// into the verdict "unknown" (fail open) and log only the code.
export class ProviderError extends Error {
    constructor(code) { super(`provider error (${code})`); this.name = 'ProviderError'; this.code = code; }
}

const RESULTS = new Set(['ok', 'catch_all', 'disposable', 'invalid', 'unknown', 'error']);

async function call(fetchImpl, url, init, timeoutMs) {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), timeoutMs);
    try {
        const res = await fetchImpl(url, { ...init, redirect: 'manual', signal: ctrl.signal });
        if (res.status === 401 || res.status === 403) throw new ProviderError('auth');
        if (res.status === 402) throw new ProviderError('credits');
        if (res.status === 429) throw new ProviderError('rate_limited');
        if (res.status >= 300) throw new ProviderError(res.status >= 500 ? 'http_5xx' : 'http_4xx');
        let body;
        try { body = await res.json(); } catch { throw new ProviderError('bad_response'); }
        if (!body || typeof body !== 'object') throw new ProviderError('bad_response');
        return body;
    } catch (e) {
        if (e instanceof ProviderError) throw e;
        throw new ProviderError(e?.name === 'AbortError' ? 'timeout' : 'network');
    } finally { clearTimeout(timer); }
}

/** MillionVerifier single-address API (GET /api/v3/). The key travels in the query string, as the vendor requires; it is never logged or echoed. */
export function createMillionVerifier({ apiKey, fetchImpl = globalThis.fetch, timeoutMs = 12_000, baseUrl = 'https://api.millionverifier.com' } = {}) {
    if (typeof apiKey !== 'string' || !apiKey.trim()) throw new Error('MillionVerifier needs an API key');
    return {
        name: 'millionverifier',
        async verify(address) {
            const u = new URL('/api/v3/', baseUrl);
            u.searchParams.set('api', apiKey.trim());
            u.searchParams.set('email', address);
            u.searchParams.set('timeout', String(Math.max(2, Math.floor(timeoutMs / 1000) - 2)));
            const body = await call(fetchImpl, u.toString(), { method: 'GET', headers: { accept: 'application/json' } }, timeoutMs);
            if (body.error) throw new ProviderError('provider_reported_error');
            const result = String(body.result ?? '').toLowerCase();
            if (!RESULTS.has(result)) throw new ProviderError('bad_response');
            return { result };
        },
    };
}

/** Exa search (POST /search). `withText` asks for page text so an address can be read from a page the crawler could not reach. */
export function createExaSearch({ apiKey, fetchImpl = globalThis.fetch, timeoutMs = 15_000, baseUrl = 'https://api.exa.ai' } = {}) {
    if (typeof apiKey !== 'string' || !apiKey.trim()) throw new Error('Exa needs an API key');
    return {
        name: 'exa',
        async search({ query, numResults = 5, includeDomains, withText = false }) {
            const payload = { query: String(query).slice(0, 300), numResults: Math.min(10, Math.max(1, numResults)), type: 'auto' };
            if (Array.isArray(includeDomains) && includeDomains.length) payload.includeDomains = includeDomains.slice(0, 5);
            if (withText) payload.contents = { text: { maxCharacters: 6000 } };
            const body = await call(fetchImpl, new URL('/search', baseUrl).toString(), {
                method: 'POST', headers: { 'content-type': 'application/json', accept: 'application/json', 'x-api-key': apiKey.trim() }, body: JSON.stringify(payload),
            }, timeoutMs);
            if (!Array.isArray(body.results)) throw new ProviderError('bad_response');
            return body.results.slice(0, 10).map((r) => ({ url: typeof r?.url === 'string' ? r.url : '', title: typeof r?.title === 'string' ? r.title : '', text: typeof r?.text === 'string' ? r.text.slice(0, 20_000) : '' })).filter((r) => r.url);
        },
    };
}

/** What the primitive does with no key: answers "unavailable" cleanly. Never throws, never makes a call. */
export function createProviders({ secrets = {}, fetchImpl = globalThis.fetch } = {}) {
    return {
        verifier: secrets.millionVerifierKey ? createMillionVerifier({ apiKey: secrets.millionVerifierKey, fetchImpl }) : null,
        searcher: secrets.exaKey ? createExaSearch({ apiKey: secrets.exaKey, fetchImpl }) : null,
    };
}
