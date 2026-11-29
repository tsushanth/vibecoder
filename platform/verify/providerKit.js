// What every provider adapter shares: the error type and one bounded HTTP call. Nothing vendor-specific lives here.
//
//   Verifier: { name, verify(address, { signal }) -> Promise<{ result }> }
//       result is one of: ok | catch_all | disposable | invalid | unknown | error
//   Searcher: { name, search({ query, numResults, includeDomains, withText, signal }) -> Promise<[{ url, title, text }]> }
//
// An adapter that cannot get an answer throws ProviderError with a short code and NO vendor text, no URL and no key: callers turn it
// into the verdict "unknown" (fail open) and log only the code.
export class ProviderError extends Error {
    constructor(code) { super(`provider error (${code})`); this.name = 'ProviderError'; this.code = code; }
}

/** Codes where the provider certainly did not do (or bill) the work: the only ones for which a unit may be given back. */
export const NOT_BILLED_CODES = Object.freeze(['auth', 'credits', 'rate_limited', 'http_5xx', 'http_4xx', 'provider_reported_error']);
export const notBilled = (e) => e instanceof ProviderError && NOT_BILLED_CODES.includes(e.code);

/** One call with a single deadline over the headers AND the body, also ended by the caller's signal. JSON object out or ProviderError. */
export async function call(fetchImpl, url, init, timeoutMs, outerSignal) {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), timeoutMs);
    const relay = () => ctrl.abort();
    outerSignal?.addEventListener('abort', relay, { once: true });
    if (outerSignal?.aborted) ctrl.abort();
    const stopped = new Promise((_, rej) => ctrl.signal.addEventListener('abort', () => rej(Object.assign(new Error('aborted'), { name: 'AbortError' })), { once: true }));
    stopped.catch(() => {});
    try {
        return await Promise.race([(async () => {
            const res = await fetchImpl(url, { ...init, redirect: 'manual', signal: ctrl.signal });
            if (res.status === 401 || res.status === 403) throw new ProviderError('auth');
            if (res.status === 402) throw new ProviderError('credits');
            if (res.status === 429) throw new ProviderError('rate_limited');
            if (res.status >= 300) throw new ProviderError(res.status >= 500 ? 'http_5xx' : 'http_4xx');
            let body;
            try { body = await res.json(); } catch { throw new ProviderError('bad_response'); }
            if (!body || typeof body !== 'object') throw new ProviderError('bad_response');
            return body;
        })(), stopped]);
    } catch (e) {
        if (e instanceof ProviderError) throw e;
        throw new ProviderError(e?.name === 'AbortError' ? 'timeout' : 'network');
    } finally { clearTimeout(timer); outerSignal?.removeEventListener('abort', relay); ctrl.abort(); }
}
