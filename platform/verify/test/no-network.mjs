// Imported first by the verify tests: any accidental use of the global fetch (that is, a real provider or website call) fails loudly.
globalThis.fetch = async (url) => { throw new Error(`network is forbidden in verify tests (tried ${String(url).slice(0, 60)})`); };
