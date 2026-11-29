/**
 * Real build progress and the build report, backend side. The build worker reports what it actually did (stage events while it works,
 * a report when it finishes); this module checks what it sent, stores it best effort, and turns it into the fields the clients poll.
 *
 * Three flags, each OFF unless the variable is exactly "true". With all of them off the progress route, the project route and the build
 * callback behave exactly as before and the new fields are dropped on arrival.
 *   REAL_PROGRESS_ENABLED  stage / reason fields on the progress poll (the old timer-derived phases stay as the fallback)
 *   BUILD_REPORT_ENABLED   store the report (browser-check status, reference picture, plan, requirement results) and return it with the project
 *   PLAN_USED_ENABLED      pass the plan the creator reviewed on to the worker with the build request
 */
import { looksLikePastedCode } from './promptGuard.js';
import { extractSecrets } from './vendor/capture.js';

export const realProgressOn = (env = process.env) => env?.REAL_PROGRESS_ENABLED === 'true';
export const buildReportOn = (env = process.env) => env?.BUILD_REPORT_ENABLED === 'true';
export const planUsedOn = (env = process.env) => env?.PLAN_USED_ENABLED === 'true';

export const STAGES = Object.freeze(['queued', 'generating', 'checking', 'repairing', 'ready', 'failed']);
const CODE = /^[a-z0-9_]{1,40}$/;
const MAX_MESSAGE = 200;

// Shown only while the worker has not reported anything yet; after this the poll goes back to the timer-derived phase and says so.
export const QUEUED_WINDOW_MS = 15000;

/** A stage event from the worker, checked: { stage, reason? } or null. `reason` is { code, message } and only counts for a failed stage. */
export function sanitizeStage(body) {
    const stage = typeof body?.stage === 'string' ? body.stage : '';
    if (!STAGES.includes(stage)) return null;
    const out = { stage };
    const r = body.reason;
    if (stage === 'failed' && r && typeof r === 'object' && typeof r.code === 'string' && CODE.test(r.code)) {
        out.reason = { code: r.code, message: typeof r.message === 'string' ? r.message.replace(/\s+/g, ' ').trim().slice(0, MAX_MESSAGE) : '' };
    }
    return out;
}

// ---- plain notes for the creator, from codes (the worker never sends free text for these)
const CHECK_NOTES = {
    timeout: 'The browser test of your app ran out of time before it finished, so it was not fully checked. Try the main buttons and tell us if something is off.',
    harness_error: 'We could not finish the browser test of your app this time, so it was not fully checked. Try the main buttons and tell us if something is off.',
};
// The builder has no usable browser. That is the same for every app until the operator fixes it, so it is a state to log and count, not a note to
// show every creator ("we could not test your app this time" would be wrong, and would be shown on every build).
export const BUILDER_UNAVAILABLE_REASONS = Object.freeze(['no_browser_configured', 'browser_library_missing', 'browser_launch_failed']);
const IMAGE_NOTES = {
    model_without_image_input: 'Your reference picture was not used: the builder that made this app cannot read pictures. Describe the look you want in words and ask for a change.',
    image_too_large: 'Your reference picture was not used because it is too large. Try a smaller picture.',
    image_unreadable: 'Your reference picture was not used because it could not be read. Try a PNG, JPEG, WebP or GIF.',
};
const GENERIC_CHECK = 'The browser test of your app could not run this time, so it was not checked for errors.';
const GENERIC_IMAGE = 'Your reference picture was not used for this build.';

const STATUS = ['pass', 'fail', 'unverified'];
const cleanText = (v, n) => String(v ?? '').replace(/\s+/g, ' ').trim().slice(0, n);

/**
 * The report from the worker, checked and size-limited: { v, check?, image?, plan?, requirements? } or null.
 * Anything not in the expected shape is dropped, never stored.
 */
export function sanitizeReport(raw) {
    if (!raw || typeof raw !== 'object') return null;
    const out = { v: 1 };
    const c = raw.check;
    if (c && ['passed', 'failed', 'skipped', 'unavailable'].includes(c.status)) {
        const reason = typeof c.reason === 'string' && CODE.test(c.reason) ? c.reason : null;
        // an older worker reported a missing browser as "skipped": it is the same state, so it is read the same way
        out.check = { status: c.status === 'skipped' && BUILDER_UNAVAILABLE_REASONS.includes(reason) ? 'unavailable' : c.status, reason };
    }
    const im = raw.image;
    if (im && typeof im === 'object') out.image = { used: im.used === true, reason: im.used === true ? null : (typeof im.reason === 'string' && CODE.test(im.reason) ? im.reason : null) };
    if (raw.plan && raw.plan.used === true) out.plan = { used: true, items: Math.max(0, Math.min(8, Math.round(Number(raw.plan.items) || 0))) };
    if (Array.isArray(raw.requirements)) {
        const reqs = raw.requirements.filter((r) => r && typeof r === 'object' && STATUS.includes(r.status)).slice(0, 12).map((r, i) => ({
            id: cleanText(r.id || `r${i + 1}`, 8),
            kind: CODE.test(String(r.kind)) ? String(r.kind) : 'other',
            text: cleanText(r.text, 100),
            source: r.source === 'plan' ? 'plan' : 'prompt',
            status: r.status,
            detail: cleanText(r.detail, 160),
        }));
        if (reqs.length) out.requirements = reqs;
    }
    return Object.keys(out).length > 1 ? out : null;
}

/** Notes to show the creator, from a sanitized report: [{ code, text }]. Empty when everything ran as expected, and when the builder simply has no browser (see above). */
export function notesFor(report) {
    const notes = [];
    if (report?.check?.status === 'skipped' && !BUILDER_UNAVAILABLE_REASONS.includes(report.check.reason)) notes.push({ code: `check_skipped:${report.check.reason || 'unknown'}`, text: CHECK_NOTES[report.check.reason] || GENERIC_CHECK });
    if (report?.image && report.image.used === false) notes.push({ code: `image_not_used:${report.image.reason || 'unknown'}`, text: IMAGE_NOTES[report.image.reason] || GENERIC_IMAGE });
    return notes;
}

/**
 * Adds the real stage to a progress payload built the old way (pure). The old fields are left exactly as they were, so a client that does not
 * know `stage` keeps working. `stageSource` says where the stage came from: 'worker' (the worker reported it), 'backend' (the build was
 * handed to the worker a moment ago) or 'estimated' (nothing was reported: `phase` is the timer-derived guess and there is no `stage`).
 */
export function withRealStage(payload, { entry = null, now = Date.now() } = {}) {
    if (payload.status === 'failed') {
        const reason = entry?.reason || null;
        return { ...payload, stage: 'failed', stageSource: entry?.stage ? 'worker' : 'estimated', ...(reason ? { reason, error: reason.message || payload.error } : {}) };
    }
    if (payload.status === 'ready') {
        return { ...payload, stage: 'ready', stageSource: 'worker', ...(entry?.checkStatus ? { checkStatus: entry.checkStatus } : {}), ...(entry?.notes?.length ? { notes: entry.notes } : {}) };
    }
    if (entry?.stage) return { ...payload, stage: entry.stage, stageSource: 'worker' };
    const startedMs = new Date(payload.startedAt).getTime();
    if (Number.isFinite(startedMs) && now - startedMs < QUEUED_WINDOW_MS) return { ...payload, stage: 'queued', stageSource: 'backend' };
    return { ...payload, stageSource: 'estimated' };
}

let columnWarned = false;
/**
 * Stores check_status, check_reason and build_report on the project. Best effort and never throws: the columns come from a migration
 * (20261129000000_projects_build_report.sql) that may not be applied yet, and a missing column must never affect a build.
 */
export async function recordBuildReport(supabase, projectId, report) {
    if (!report || !projectId) return false;
    try {
        const { error } = await supabase.from('projects').update({
            check_status: report.check?.status ?? null,
            check_reason: report.check?.reason ?? null,
            build_report: report,
        }).eq('id', projectId);
        if (error) {
            if (!columnWarned) { columnWarned = true; console.warn(`[build-report] not stored (migration not applied?) code=${error.code || 'none'}`); }
            return false;
        }
        return true;
    } catch (e) {
        if (!columnWarned) { columnWarned = true; console.warn(`[build-report] not stored: ${e?.name || 'error'}`); }
        return false;
    }
}

/** What the project route returns for a stored report: { checkStatus, checkReason, notes, requirements } or null. Reads its own columns so a missing column cannot break the project read. */
export async function readBuildReport(supabase, projectId) {
    try {
        const { data, error } = await supabase.from('projects').select('check_status, check_reason, build_report').eq('id', projectId).single();
        if (error || !data) return null;
        const report = sanitizeReport(data.build_report);
        if (!report && !data.check_status) return null;
        return { checkStatus: data.check_status ?? report?.check?.status ?? null, checkReason: data.check_reason ?? report?.check?.reason ?? null, notes: notesFor(report), requirements: report?.requirements || [], planUsed: report?.plan?.used === true };
    } catch {
        return null;
    }
}

// ---- the bar between two stage events
// A model call takes a minute or two and the worker sends one event when it starts. Without this the bar would sit at the stage's own percent
// for that whole time (and the timer fallback this replaces moved smoothly). From the stage's percent towards a ceiling below the next stage's
// percent, over the time the stage usually takes. An estimate of effort, never shown as a time. The worker keeps the same table
// (worker/lib/buildreport.js RAMPS). Only for events that carry a valid stage, so an older worker's events behave exactly as before.
const RAMPS = { generating: { from: 10, to: 65, seconds: 120 }, checking: { from: 70, to: 78, seconds: 30 }, repairing: { from: 80, to: 93, seconds: 60 } };
export const rampFor = (stage) => (Object.hasOwn(RAMPS, stage) ? { ...RAMPS[stage] } : null);
export function rampPercent(ramp, elapsedMs) {
    if (!ramp) return 0;
    const f = Math.max(0, Math.min(1, (Number(elapsedMs) || 0) / (ramp.seconds * 1000)));
    return Math.round(ramp.from + (ramp.to - ramp.from) * f);
}

// ---- the reviewed plan is untrusted text
// The plan comes from the client, not necessarily from what /plan returned, so each item gets what the build prompt gets: the pasted-code check,
// the link check and the credential check. An item that trips one drops the whole plan (the build goes on without it, nothing is redacted into a
// placeholder that points at nothing). Line breaks and a rules-looking header are removed, so an item cannot start a line of its own in the
// builder's request. Same function and limits as worker/lib/buildreport.js guardPlan (the worker applies it again: it does not trust this side).
const CONTROL_CHARS = /[\u0000-\u001f\u007f-\u009f\u2028\u2029]/g;
const RULES_HEADER = /\b(?:important\s+)?(?:rules?|instructions?|system(?:\s+prompt)?|assistant|developer)\s*:/gi;
const LOOSE_CREDENTIAL = /\b(?:api[ _-]?key|secret|token|password|passwd)\b\s*(?:is\b|[:=])\s*(?!\[)\S{6,}/i;
const PLACEHOLDER = /\[SECRET:([A-Za-z0-9_]{1,64})\]/g;
const MAX_ITEM_SCAN = 2000; // each item is checked up to here, then clipped for use
const MAX_ITEMS_SCAN = 50;

const placeholderNames = (text) => new Set([...String(text ?? '').matchAll(PLACEHOLDER)].map((m) => m[1]));
const oneLine = (v) => (typeof v === 'string' ? v.slice(0, MAX_ITEM_SCAN).replace(CONTROL_CHARS, ' ').replace(/\s+/g, ' ').trim() : '');
const withoutHeader = (t, n) => t.replace(RULES_HEADER, ' ').replace(/\s+/g, ' ').trim().slice(0, n);

function whyNotOk(text, allowed) {
    if (looksLikePastedCode(text)) return 'code';
    if (/https?:\/\/\S+/i.test(text)) return 'url';
    const rest = text.replace(PLACEHOLDER, (m, name) => (allowed.has(name) ? ' ' : m)); // a placeholder the creator's own prompt holds is only a name
    if (extractSecrets(rest).found.length > 0 || LOOSE_CREDENTIAL.test(rest) || /\[SECRET:/i.test(rest)) return 'secret';
    return null;
}

/**
 * { plan, dropped }: the plan to forward, or plan null with `dropped` ('code' | 'url' | 'secret') when an item was refused, or null when there is
 * simply nothing usable. `prompt` is the build prompt after credential capture: a [SECRET:NAME] placeholder is accepted only if the prompt holds it too.
 */
export function guardPlan(raw, { prompt = '' } = {}) {
    if (!raw || typeof raw !== 'object') return { plan: null, dropped: null };
    const allowed = placeholderNames(prompt);
    const summary = oneLine(raw.summary);
    const style = oneLine(raw.style);
    const features = Array.isArray(raw.features) ? raw.features.slice(0, MAX_ITEMS_SCAN).map(oneLine).filter(Boolean).slice(0, 8) : [];
    for (const t of [summary, style, ...features]) {
        const why = whyNotOk(t, allowed);
        if (why) return { plan: null, dropped: why };
    }
    const cleanSummary = withoutHeader(summary, 400);
    const cleanFeatures = features.map((f) => withoutHeader(f, 120)).filter(Boolean);
    if (!cleanSummary || !cleanFeatures.length) return { plan: null, dropped: null };
    return { plan: { summary: cleanSummary, features: cleanFeatures, style: withoutHeader(style, 200) || 'Clean, modern, mobile-friendly' }, dropped: null };
}
