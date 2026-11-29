// The web-search adapter (Exa, POST /search). The only vendor-specific file for search: request shape, auth header and result fields.
// `withText` asks for page text so an address can be read from a page the crawler could not reach.
import { ProviderError, call } from './providerKit.js';

export function createExaSearch({ apiKey, fetchImpl = globalThis.fetch, timeoutMs = 15_000, baseUrl = 'https://api.exa.ai' } = {}) {
    if (typeof apiKey !== 'string' || !apiKey.trim()) throw new Error('the search adapter needs an API key');
    return {
        name: 'exa',
        async search({ query, numResults = 5, includeDomains, withText = false, signal }) {
            const payload = { query: String(query).slice(0, 300), numResults: Math.min(10, Math.max(1, numResults)), type: 'auto' };
            if (Array.isArray(includeDomains) && includeDomains.length) payload.includeDomains = includeDomains.slice(0, 5);
            if (withText) payload.contents = { text: { maxCharacters: 6000 } };
            const body = await call(fetchImpl, new URL('/search', baseUrl).toString(), {
                method: 'POST', headers: { 'content-type': 'application/json', accept: 'application/json', 'x-api-key': apiKey.trim() }, body: JSON.stringify(payload),
            }, timeoutMs, signal);
            if (!Array.isArray(body.results)) throw new ProviderError('bad_response');
            return body.results.slice(0, 10).map((r) => ({ url: typeof r?.url === 'string' ? r.url : '', title: typeof r?.title === 'string' ? r.title : '', text: typeof r?.text === 'string' ? r.text.slice(0, 20_000) : '' })).filter((r) => r.url);
        },
    };
}

/** The neutral name the rest of the code uses. */
export const createSearchProvider = createExaSearch;
