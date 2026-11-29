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
    no_browser_configured: 'We could not test your app in a browser this time, so it was not checked for errors. It may work fine: try the main buttons and tell us if something is off.',
    browser_library_missing: 'We could not test your app in a browser this time, so it was not checked for errors. It may work fine: try the main buttons and tell us if something is off.',
    browser_launch_failed: 'We could not test your app in a browser this time, so it was not checked for errors. It may work fine: try the main buttons and tell us if something is off.',
    timeout: 'The browser test of your app ran out of time before it finished, so it was not fully checked. Try the main buttons and tell us if something is off.',
    harness_error: 'We could not finish the browser test of your app this time, so it was not fully checked. Try the main buttons and tell us if something is off.',
};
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
    if (c && ['passed', 'failed', 'skipped'].includes(c.status)) out.check = { status: c.status, reason: typeof c.reason === 'string' && CODE.test(c.reason) ? c.reason : null };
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

/** Notes to show the creator, from a sanitized report: [{ code, text }]. Empty when everything ran as expected. */
export function notesFor(report) {
    const notes = [];
    if (report?.check?.status === 'skipped') notes.push({ code: `check_skipped:${report.check.reason || 'unknown'}`, text: CHECK_NOTES[report.check.reason] || GENERIC_CHECK });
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
