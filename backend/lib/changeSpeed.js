// How fast one change is made, and where its time went.
//
// CHANGE_EFFORT (unset: as before). The reasoning effort the build model is asked to spend on a change (worker lib/speed.js):
//   'low' | 'medium'            every change
//   'internal:low' | 'internal:medium'   only accounts marked internal (users.is_internal), for timed test jobs before everyone gets it
// A new app is never affected. Anything else: unset.
//
// speedProps: the worker's `speed` summary of one change (calls, tokens, model milliseconds, repairs, how the edit was made) as
// tweak_timing props. Counts and codes only.
const EFFORTS = new Set(['low', 'medium']);

export function changeEffortMode(env = process.env) {
    const raw = String(env.CHANGE_EFFORT || '').trim().toLowerCase();
    const internalOnly = raw.startsWith('internal:');
    const effort = internalOnly ? raw.slice('internal:'.length) : raw;
    return EFFORTS.has(effort) ? { effort, internalOnly } : null;
}

/** The effort to send with this change, or null. isInternal() is asked only when the mode is limited to internal accounts. */
export async function changeEffortFor({ env = process.env, isInternal = async () => false } = {}) {
    const mode = changeEffortMode(env);
    if (!mode) return null;
    if (!mode.internalOnly) return mode.effort;
    try { return (await isInternal()) === true ? mode.effort : null; } catch { return null; }
}

const EDIT_MODES = new Set(['applied', 'fallback', 'whole']);
const int = (v) => (Number.isFinite(v) && v >= 0 ? Math.round(v) : undefined);

export function speedProps(speed) {
    if (!speed || typeof speed !== 'object') return {};
    const out = {
        calls: int(speed.calls),
        failed_calls: int(speed.failedCalls),
        ms_model: int(speed.modelMs),
        ms_last_call: int(speed.lastCallMs),
        prompt_tokens: int(speed.promptTokens),
        completion_tokens: int(speed.completionTokens),
        reasoning_tokens: int(speed.reasoningTokens),
        cached_tokens: int(speed.cachedTokens),
        fixes: int(speed.fixes),
        edit_mode: EDIT_MODES.has(speed.edits) ? speed.edits : undefined,
        effort: EFFORTS.has(speed.effort) ? speed.effort : undefined,
    };
    return Object.fromEntries(Object.entries(out).filter(([, v]) => v !== undefined));
}
