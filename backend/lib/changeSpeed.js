// How fast one change is made, and where its time went.
//
// CHANGE_EFFORT (unset: as before). The reasoning effort the build model is asked to spend on a change (worker lib/speed.js):
//   'low' | 'medium'            every change
//   'internal:low' | 'internal:medium'   only accounts marked internal (users.is_internal), for timed test jobs before everyone gets it
// A new app is never affected. Anything else: unset.
//
// CHANGE_EDIT_REPAIRS (unset: as before). 'on': a change whose first draft fails its checks is repaired with edit blocks instead of
// whole files (worker lib/generate.js editRepairs); 'internal': only for internal accounts.
//
// CHANGE_STALL_WATCH (unset: as before). 'on': every model call of a change, and of a new build (stallWatchFor), is streamed and watched; one that sends nothing for
// 45 s, or stops for 30 s mid-reply, is dropped and asked again at once (worker lib/llm.js stallWatch). 'internal': internal accounts only.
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

export function editRepairsMode(env = process.env) {
    const raw = String(env.CHANGE_EDIT_REPAIRS || '').trim().toLowerCase();
    return raw === 'on' ? { internalOnly: false } : raw === 'internal' ? { internalOnly: true } : null;
}

export function stallWatchMode(env = process.env) {
    const raw = String(env.CHANGE_STALL_WATCH || '').trim().toLowerCase();
    return raw === 'on' ? { internalOnly: false } : raw === 'internal' ? { internalOnly: true } : null;
}

/** { stallWatch: true } for a new build when CHANGE_STALL_WATCH covers this account, else {} (same switch as changes). */
export async function stallWatchFor({ env = process.env, isInternal = async () => false } = {}) {
    const sw = stallWatchMode(env);
    if (!sw) return {};
    if (!sw.internalOnly) return { stallWatch: true };
    try { return (await isInternal()) === true ? { stallWatch: true } : {}; } catch { return {}; }
}

/** The speed fields to send with this change ({ effort?, editRepairs?, stallWatch? }). isInternal() is asked at most once, and only when needed. */
export async function changeSpeedFields({ env = process.env, isInternal = async () => false } = {}) {
    let known;
    const internal = async () => { if (known === undefined) { try { known = (await isInternal()) === true; } catch { known = false; } } return known; };
    const effort = await changeEffortFor({ env, isInternal: internal });
    const er = editRepairsMode(env);
    const editRepairs = !!er && (!er.internalOnly || await internal());
    const sw = stallWatchMode(env);
    const stallWatch = !!sw && (!sw.internalOnly || await internal());
    return { ...(effort && { effort }), ...(editRepairs && { editRepairs: true }), ...(stallWatch && { stallWatch: true }) };
}

const EDIT_WHY = new Set(['not_found', 'ambiguous', 'unreadable', 'no_file', 'too_many', 'too_big', 'other']);
const EDIT_MODES = new Set(['applied', 'patched', 'fallback', 'whole']);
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
        edit_repairs: speed.editRepairs === true ? true : undefined,
        edit_why: EDIT_WHY.has(speed.editWhy) ? speed.editWhy : undefined,
        missed_edits: int(speed.missedEdits),
        stall_watch: speed.stallWatch === true ? true : undefined,
        stalls: speed.stallWatch === true ? int(speed.stalls) : undefined,
        ms_first_byte: int(speed.firstByteMs),
    };
    return Object.fromEntries(Object.entries(out).filter(([, v]) => v !== undefined));
}
