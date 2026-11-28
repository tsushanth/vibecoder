// The four per-build growth props, shared by the event code and the recorder. No imports: safe to load anywhere.
const GROWTH_KEYS = ['locale', 'country', 'prompt_lang', 'prompt_script'];

/** Two requests that create a person's first and second project this close together count as one burst (lib/growth.js recordProject). */
export const BURST_MS = 2 * 60_000;

/** Copies the non-empty growth keys of `ctx`. */
export const pickContext = (ctx) => {
    const out = {};
    for (const k of GROWTH_KEYS) if (ctx && typeof ctx[k] === 'string' && ctx[k]) out[k] = ctx[k];
    return out;
};
