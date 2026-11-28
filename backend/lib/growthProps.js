// The four per-build growth props, shared by the event code and the recorder. No imports: safe to load anywhere.
const GROWTH_KEYS = ['locale', 'country', 'prompt_lang', 'prompt_script'];

/** Builds of one person that finish this close together count as one burst (lib/growth.js readyMilestones). Covers a build's own duration. */
export const BURST_MS = 5 * 60_000;

/** Copies the non-empty growth keys of `ctx`. */
export const pickContext = (ctx) => {
    const out = {};
    for (const k of GROWTH_KEYS) if (ctx && typeof ctx[k] === 'string' && ctx[k]) out[k] = ctx[k];
    return out;
};
