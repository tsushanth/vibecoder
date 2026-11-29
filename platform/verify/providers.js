// Builds the providers vibe.verify runs against from the configured keys. Interfaces and the shared error type: providerKit.js.
// Everything vendor-specific (request shapes, result vocabularies, default hosts) lives in the two adapter files next to this one;
// swapping a provider means adding an adapter and changing the two imports below.
// With no key the factory builds nothing and the primitive answers "unavailable" cleanly (never throws, never makes a call).
import { createEmailVerifier } from './emailAdapter.js';
import { createSearchProvider } from './searchAdapter.js';

export { ProviderError, notBilled, NOT_BILLED_CODES } from './providerKit.js';
export { createEmailVerifier, createSearchProvider };

/** baseUrls: optional https overrides of the providers' hosts (a sandbox, or a fake host in tests). */
export function createProviders({ secrets = {}, fetchImpl = globalThis.fetch, baseUrls = {} } = {}) {
    return {
        verifier: secrets.emailKey ? createEmailVerifier({ apiKey: secrets.emailKey, fetchImpl, ...(baseUrls.email ? { baseUrl: baseUrls.email } : {}) }) : null,
        searcher: secrets.searchKey ? createSearchProvider({ apiKey: secrets.searchKey, fetchImpl, ...(baseUrls.search ? { baseUrl: baseUrls.search } : {}) }) : null,
    };
}
