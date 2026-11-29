// Imported first by the verify tests: any accidental use of the global fetch (that is, a real provider or website call) fails loudly.
// the real one is kept only so a test can talk to a socket it opened itself on 127.0.0.1
globalThis.__realFetch ??= globalThis.fetch;
globalThis.fetch = async (url) => { throw new Error(`network is forbidden in verify tests (tried ${String(url).slice(0, 60)})`); };
