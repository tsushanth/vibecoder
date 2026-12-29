// Where one change's model time went, from its call lines (lib/llm.js ModelRouter view onCall): counts and milliseconds only, never
// what was asked or answered. The API stores these with tweak_timing, so the slow changes can be told apart (long reasoning, a long
// reply, a repair, a failed call before the one that answered).

/** The reasoning effort a change is asked with (CHANGE_EFFORT on the API, sent per change). Anything else: the model's default. */
export const CHANGE_EFFORTS = new Set(['low', 'medium']);
export const changeEffort = (v) => (typeof v === 'string' && CHANGE_EFFORTS.has(v) ? v : null);

const n = (v) => (Number.isFinite(v) && v > 0 ? Math.round(v) : 0);

export function speedSummary(calls) {
    const list = Array.isArray(calls) ? calls : [];
    const sum = (k) => list.reduce((t, c) => t + n(c?.[k]), 0);
    return {
        calls: list.length,
        failedCalls: list.filter((c) => c && c.ok === false).length,
        modelMs: sum('ms'),
        lastCallMs: n(list.at(-1)?.ms),
        promptTokens: sum('promptTokens'),
        completionTokens: sum('completionTokens'),
        reasoningTokens: sum('reasoningTokens'),
        cachedTokens: sum('cachedTokens'),
        // stall watch (lib/llm.js): calls dropped for sending nothing too long, and how long the first call waited for its first data
        stalls: sum('stalls'),
        ...(Number.isFinite(list[0]?.firstMs) && { firstByteMs: n(list[0].firstMs) }),
    };
}
