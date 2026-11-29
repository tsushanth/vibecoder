// The email-verification adapter (MillionVerifier single-address API, GET /api/v3/). The only vendor-specific file for verification:
// request shape, result vocabulary and where the key goes. The key travels in the query string, as the vendor requires; it is never
// logged or echoed (errors are short codes only).
import { ProviderError, call } from './providerKit.js';

const RESULTS = new Set(['ok', 'catch_all', 'disposable', 'invalid', 'unknown', 'error']);

export function createMillionVerifier({ apiKey, fetchImpl = globalThis.fetch, timeoutMs = 12_000, baseUrl = 'https://api.millionverifier.com' } = {}) {
    if (typeof apiKey !== 'string' || !apiKey.trim()) throw new Error('the email verification adapter needs an API key');
    return {
        name: 'millionverifier',
        async verify(address, { signal } = {}) {
            const u = new URL('/api/v3/', baseUrl);
            u.searchParams.set('api', apiKey.trim());
            u.searchParams.set('email', address);
            u.searchParams.set('timeout', String(Math.max(2, Math.floor(timeoutMs / 1000) - 2)));
            const body = await call(fetchImpl, u.toString(), { method: 'GET', headers: { accept: 'application/json' } }, timeoutMs, signal);
            if (body.error) throw new ProviderError('provider_reported_error');
            const result = String(body.result ?? '').toLowerCase();
            if (!RESULTS.has(result)) throw new ProviderError('bad_response');
            return { result };
        },
    };
}

/** The neutral name the rest of the code uses. */
export const createEmailVerifier = createMillionVerifier;
