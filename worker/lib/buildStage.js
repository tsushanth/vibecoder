// The real stages of a build, for the progress screen: generating (a model is writing the app), checking (the automated
// checks are running on a draft) and repairing (a model call after a check: fixing what it found, or the next model trying
// again). Nothing here is timed: a stage changes only when the build does. The API adds queued, done and failed.
//
// No model call and no change to what is built: the generator's `llm` and `check` are wrapped so that each call also
// reports which stage the build is in.

export const BUILD_STAGES = ['generating', 'checking', 'repairing'];

// For clients that read the stream's old fields: the old phase name that means the same thing, a fixed percent per stage.
const STAGE_STATUS = {
    generating: { phase: 'generate', message: 'Writing your app', progressPercent: 10 },
    checking: { phase: 'validate', message: 'Checking that your app works', progressPercent: 60 },
    repairing: { phase: 'fix', message: 'Fixing problems the check found', progressPercent: 75 },
};

/**
 * The stream's status event for a stage (old fields kept for older clients). A change says so while it is being written.
 * text: this app's own line for the stage (lib/progressText.js), in the request's language: it replaces the generic message and
 * detail, and is also sent as stageText so a client can tell it from the generic text.
 */
export function stageStatus(stage, { change = false, text = null } = {}) {
    const s = STAGE_STATUS[stage];
    if (!s) return null;
    const own = typeof text === 'string' && text ? text : null;
    return { type: 'status', stage, ...s, ...(change && stage === 'generating' && { message: 'Making your change' }), ...(own && { message: own, detail: own, stageText: own }), progressEndPct: 95 };
}

/** The API's progress endpoint, next to the build-complete callback it was given. null when the callback is not that route. */
export function progressUrlFor(callbackUrl) {
    if (typeof callbackUrl !== 'string') return null;
    const m = callbackUrl.match(/^(https?:\/\/[^?#\s]+)\/build-complete(?:[?#].*)?$/);
    return m ? `${m[1]}/progress` : null;
}

/**
 * Tracks one build's stage and calls onStage(stage, seq) each time it changes. seq grows by one per change, so a receiver
 * can drop an update that arrives after a newer one.
 */
export function createStageTracker(onStage) {
    let stage = null;
    let seq = 0;
    let checked = false; // a model call after the first check is a repair
    const set = (next) => {
        if (next === stage) return;
        stage = next;
        seq += 1;
        try { onStage?.(next, seq); } catch { /* reporting never breaks a build */ }
    };
    return {
        get stage() { return stage; },
        generating: () => set('generating'),
        /** Reports the current stage again (same stage, newer seq): its text changed. Nothing before the first stage. */
        refresh: () => {
            if (!stage) return;
            seq += 1;
            try { onStage?.(stage, seq); } catch { /* reporting never breaks a build */ }
        },
        wrapCheck: (check) => async (...args) => {
            checked = true;
            set('checking');
            return check(...args);
        },
        wrapLlm: (llm) => {
            if (!llm) return llm;
            return new Proxy(llm, {
                get(target, key) {
                    if (key === 'chat') {
                        return (...args) => {
                            set(checked ? 'repairing' : 'generating');
                            return target.chat(...args);
                        };
                    }
                    const v = Reflect.get(target, key, target);
                    return typeof v === 'function' ? v.bind(target) : v;
                },
            });
        },
    };
}

/** Sends a stage to the API without waiting on it. Resolves true when the API took it; never throws. */
export function postStage({ url, secret, stage, seq, text = null, timeoutMs = 5000, fetchImpl = globalThis.fetch }) {
    if (!url || !BUILD_STAGES.includes(stage) || typeof fetchImpl !== 'function') return Promise.resolve(false);
    return Promise.resolve()
        .then(() => fetchImpl(url, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', 'x-worker-secret': secret || '' },
            body: JSON.stringify({ stage, seq, ...(typeof text === 'string' && text && { text }) }),
            signal: AbortSignal.timeout(timeoutMs),
        }))
        .then((r) => !!r?.ok)
        .catch(() => false);
}
