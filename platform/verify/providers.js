// Builds the providers vibe.verify runs against from the configured keys. Interfaces and the shared error type: providerKit.js.
// Vendor details live only in the two adapter files (millionverifier.js, exa.js); swapping a vendor means adding an adapter here.
// With no key the factory builds nothing and the primitive answers "unavailable" cleanly (never throws, never makes a call).
import { createMillionVerifier } from './millionverifier.js';
import { createExaSearch } from './exa.js';

export { ProviderError, notBilled, NOT_BILLED_CODES } from './providerKit.js';
export { createMillionVerifier, createExaSearch };

export function createProviders({ secrets = {}, fetchImpl = globalThis.fetch } = {}) {
    return {
        verifier: secrets.emailKey ? createMillionVerifier({ apiKey: secrets.emailKey, fetchImpl }) : null,
        searcher: secrets.searchKey ? createExaSearch({ apiKey: secrets.searchKey, fetchImpl }) : null,
    };
}
