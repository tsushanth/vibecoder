// What the build really did, reported instead of guessed: stage events (queued, generating, checking, repairing, ready, failed with the
// real reason), whether the browser check ran, whether a reference picture was used, whether a reviewed plan was used, and the
// per-requirement check results. Every part is behind its own flag and every flag is OFF unless the variable is exactly "true".
// With all flags off nothing in this file is called on the build path, so builds are exactly as before.

export const FLAG_NAMES = Object.freeze({
    stages: 'BUILD_STAGES_ENABLED',
    checkStatus: 'CHECK_STATUS_ENABLED',
    planUsed: 'PLAN_USED_ENABLED',
    referenceImage: 'REFERENCE_IMAGE_ENABLED',
    requirementChecks: 'REQUIREMENT_CHECKS_ENABLED',
});

export function readFlags(env = process.env) {
    const on = (name) => env?.[name] === 'true';
    return Object.fromEntries(Object.entries(FLAG_NAMES).map(([k, name]) => [k, on(name)]));
}

// ---- stages
// `phase` keeps the names the shipped clients already understand (generate, validate, fix, polish, verify, package), so a client that has
// never heard of `stage` still shows the right step. `stage` is the new, exact name.
export const STAGES = Object.freeze(['queued', 'generating', 'checking', 'repairing', 'ready', 'failed']);
const STAGE_INFO = {
    queued: { phase: 'generate', percent: 5, message: 'Waiting for a builder' },
    generating: { phase: 'generate', percent: 10, message: 'Writing your app' },
    checking: { phase: 'validate', percent: 70, message: 'Testing your app' },
    repairing: { phase: 'fix', percent: 80, message: 'Fixing problems found while testing' },
    ready: { phase: 'package', percent: 95, message: 'Your app is ready' },
    failed: { phase: 'failed', percent: 0, message: 'The build did not finish' },
};

/** One progress event for the backend / client: { stage, phase, message, detail, percent, reason? }. */
export function stageEvent(stage, { reason = null, detail = '' } = {}) {
    const info = STAGE_INFO[stage];
    if (!info) return null;
    const ev = { stage, phase: info.phase, message: info.message, detail: String(detail || info.message).slice(0, 200), percent: info.percent };
    if (reason) ev.reason = reason;
    return ev;
}

/** The plain-language reason for a failed build, from the generator's cause code. `code` is stable; `message` is shown to the creator. */
const FAILURE_MESSAGES = {
    check_failed: 'The app did not pass its automatic checks, even after one repair attempt.',
    scan_failed: 'The app was stopped by a safety check (it contained a hard-coded secret or a call to an outside service).',
    provider_error: 'The AI builder had a problem and could not finish. Please try again.',
    declined_text: 'The AI builder replied without producing an app. Try describing the app a little differently.',
    no_files: 'The AI builder did not return usable files. Please try again.',
    budget: 'The builder has reached its limit for now. Please try again later.',
    timeout: 'The build took too long and was stopped. Please try again.',
    worker_error: 'The build stopped because of an internal error. Please try again.',
};
export function failureReason(cause, overrides = {}) {
    const code = Object.hasOwn(FAILURE_MESSAGES, cause) ? cause : 'worker_error';
    return { code, message: overrides[code] || FAILURE_MESSAGES[code] };
}

/**
 * Turns generateApp's onEvent calls into stage events. `send(event)` delivers one (to the backend, or onto the build stream); it may be
 * async and may fail: nothing here ever throws into the build. Repeated stages in a row are sent once.
 */
export function makeStageReporter({ enabled, send }) {
    let last = null;
    const emit = (stage, extra) => {
        if (!enabled) return;
        const ev = stageEvent(stage, extra);
        if (!ev) return;
        if (ev.stage === last && !extra?.reason) return;
        last = ev.stage;
        try { Promise.resolve(send(ev)).catch(() => {}); } catch { /* ignore */ }
    };
    return {
        emit,
        /** generateApp's onEvent */
        onGenerate(e) {
            if (e?.type === 'generating') emit('generating', { detail: e.call > 1 ? 'Trying again with another builder' : undefined });
            else if (e?.type === 'checking') emit('checking');
            else if (e?.type === 'repairing') emit('repairing', { detail: e.problems ? `Fixing ${e.problems} problem${e.problems === 1 ? '' : 's'} found while testing` : undefined });
        },
    };
}

/** The progress URL for a build, derived from the callback URL the backend gave us. null when it is not the expected shape. */
export function progressUrlFor(callbackUrl) {
    return typeof callbackUrl === 'string' && /\/build-complete$/.test(callbackUrl) ? callbackUrl.replace(/\/build-complete$/, '/progress') : null;
}

/** Posts events to the backend in order, never blocking the build and never throwing. flush() waits (bounded) for what is queued. */
export function makeProgressPoster({ url, secret, fetchImpl = globalThis.fetch, timeoutMs = 3000 }) {
    let chain = Promise.resolve();
    const post = (ev) => {
        if (!url) return Promise.resolve();
        chain = chain.then(async () => {
            try {
                await fetchImpl(url, { method: 'POST', headers: { 'Content-Type': 'application/json', 'x-worker-secret': secret }, body: JSON.stringify(ev), signal: AbortSignal.timeout(timeoutMs) });
            } catch { /* a lost progress event is only a less detailed progress bar */ }
        });
        return chain;
    };
    return { post, flush: (maxMs = 4000) => Promise.race([chain, new Promise((r) => setTimeout(r, maxMs).unref?.())]) };
}

// ---- plan
/** Same shape and limits as the backend's plan normaliser (backend/routes/projects.routes.js normalizePlan). null when unusable. */
export function normalizePlan(raw) {
    if (!raw || typeof raw !== 'object') return null;
    const summary = typeof raw.summary === 'string' ? raw.summary.trim().slice(0, 400) : '';
    const style = typeof raw.style === 'string' ? raw.style.trim().slice(0, 200) : '';
    const features = Array.isArray(raw.features) ? raw.features.filter((f) => typeof f === 'string' && f.trim()).map((f) => f.trim().slice(0, 120)).slice(0, 8) : [];
    if (!summary || !features.length) return null;
    return { summary, features, style: style || 'Clean, modern, mobile-friendly' };
}

// ---- reference picture
const MAX_IMAGE_BYTES = 4 * 1024 * 1024; // what is sent to a model; a phone photo is usually larger, and the model does not need the full size

function sniffMime(buf) {
    if (buf.length >= 8 && buf[0] === 0x89 && buf.toString('latin1', 1, 4) === 'PNG') return 'image/png';
    if (buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return 'image/jpeg';
    if (buf.length >= 12 && buf.toString('latin1', 0, 4) === 'RIFF' && buf.toString('latin1', 8, 12) === 'WEBP') return 'image/webp';
    if (buf.length >= 6 && /^GIF8[79]a$/.test(buf.toString('latin1', 0, 6))) return 'image/gif';
    return null;
}

/** { ok:true, image:{ dataUrl, mime, bytes } } or { ok:false, reason: 'image_unreadable' | 'image_too_large' }. */
export function prepareImage(base64, { maxBytes = MAX_IMAGE_BYTES } = {}) {
    if (typeof base64 !== 'string' || !base64) return { ok: false, reason: 'image_unreadable' };
    const clean = base64.replace(/^data:[^,]*,/, '').replace(/\s+/g, '');
    if (!/^[A-Za-z0-9+/]+={0,2}$/.test(clean)) return { ok: false, reason: 'image_unreadable' };
    // size from the text length before decoding anything large
    if (Math.floor(clean.length * 0.75) > maxBytes) return { ok: false, reason: 'image_too_large' };
    const buf = Buffer.from(clean, 'base64');
    const mime = sniffMime(buf);
    if (!mime) return { ok: false, reason: 'image_unreadable' };
    return { ok: true, image: { dataUrl: `data:${mime};base64,${clean}`, mime, bytes: buf.length } };
}

/** The models of the chain that accept a picture. Empty unless the operator lists them: nothing in the repo documents which models do. */
export function visionModelSet(env = process.env) {
    return new Set(String(env?.DIRECT_VISION_MODELS || '').split(',').map((m) => m.trim()).filter(Boolean));
}

// ---- report
const REASON_RE = /^[a-z0-9_]{1,40}$/;
const cleanCode = (v) => (typeof v === 'string' && REASON_RE.test(v) ? v : null);

/**
 * The report sent with a finished build: { v:1, check?, image?, plan?, requirements? }. null when there is nothing to say.
 *   runtime: { status, reason } from the browser check (flag checkStatus)
 *   imageInfo: { provided, used, reason } (flag referenceImage)
 *   planUsed: number of plan items given to the builder (flag planUsed)
 *   requirements: results from requirements.js (flag requirementChecks)
 */
export function assembleReport({ runtime = null, imageInfo = null, planUsed = 0, requirements = null } = {}) {
    const r = { v: 1 };
    if (runtime && ['passed', 'failed', 'skipped'].includes(runtime.status)) r.check = { status: runtime.status, reason: cleanCode(runtime.reason) };
    if (imageInfo?.provided) r.image = { used: !!imageInfo.used, reason: imageInfo.used ? null : cleanCode(imageInfo.reason) };
    if (planUsed > 0) r.plan = { used: true, items: Math.min(planUsed, 8) };
    if (Array.isArray(requirements) && requirements.length) r.requirements = requirements;
    return Object.keys(r).length > 1 ? r : null;
}
