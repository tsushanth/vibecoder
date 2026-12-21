// What the build server's headless browser check of a new app came to (worker/lib/browsercheck.js checkSummary), kept on the
// project row in `build_check` (migration 20261218000100). The worker is trusted, but the value is still reduced to a fixed shape
// so nothing else is ever stored. Optional creator notes never change whether the app ships.

import { normalizeSelfTest, selfTestOn } from './selfTest.js';

const RESULTS = new Set(['passed', 'failed', 'unavailable', 'not_run']);
const REASONS = new Set(['no_browser', 'no_library', 'timeout', 'harness', 'static_checks']);

/** The stored shape, or null when the worker sent nothing usable (an older worker sends nothing). */
export function normalizeBuildCheck(raw, { now = () => new Date() } = {}) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw) || !RESULTS.has(raw.browser)) return null;
    const unresolved = Number.isInteger(raw.unresolved) && raw.unresolved > 0 ? Math.min(raw.unresolved, 99) : 0;
    return { browser: raw.browser, ...(REASONS.has(raw.reason) && { reason: raw.reason }), unresolved, at: now().toISOString() };
}

/** Best effort, after the row is ready: a missing column (migration not applied) or any error is logged and never fails the build.
 *  selfTest: the worker's self-test report (lib/selfTest.js), kept beside the browser check when SELF_TEST_ENABLED is on. */
export async function storeBuildCheck(supabase, projectId, raw, { selfTest = null, env = process.env } = {}) {
    const base = normalizeBuildCheck(raw);
    const tested = selfTestOn(env) ? normalizeSelfTest(selfTest) : null;
    const check = base || tested ? { ...(base || { at: new Date().toISOString() }), ...(tested && { selfTest: tested }) } : null;
    const picture = buildReportOn(env) && pictureNotes.has(raw?.picture) ? raw.picture : null;
    if (!check && !picture) return false;
    const stored = check || { at: new Date().toISOString() };
    if (picture) stored.picture = picture;
    try {
        const { error } = await supabase.from('projects').update({ build_check: stored }).eq('id', projectId);
        if (error) { console.warn(`[build-check] not stored code=${error.code || 'none'}`); return false; }
        console.log(`[build-check] ${projectId} browser=${stored.browser || 'none'}${stored.reason ? ` reason=${stored.reason}` : ''} unresolved=${stored.unresolved ?? 0}${stored.selfTest ? ` selfTest=${stored.selfTest.items.map((i) => `${i.id}:${i.status}`).join(',') || 'not_run'}` : ''}`);
        return true;
    } catch (e) {
        console.warn(`[build-check] not stored: ${e?.name || 'error'}`);
        return false;
    }
}

// Opt in separately on the worker and API. Only fixed status codes cross the boundary.
export const buildReportOn = (env = process.env) => env.BUILD_REPORT_ENABLED === 'true';
const pictureNotes = new Map([
    ['not_sent', 'The model built this app without using your reference picture.'],
    ['image_unreadable', 'The builder could not read your reference picture. Try a PNG or JPEG.'],
    ['image_too_large', 'The builder could not use your reference picture. Try a smaller file.'],
]);

export function withBuildReport(notes, raw, env = process.env) {
    if (!buildReportOn(env)) return notes;
    const lines = [];
    if (raw?.browser === 'unavailable' && raw.reason === 'timeout') {
        lines.push('The browser check timed out. Try the app before sharing it.');
    } else if (raw?.browser === 'unavailable' && raw.reason === 'harness') {
        lines.push('The browser check could not finish. Try the app before sharing it.');
    }
    if (pictureNotes.has(raw?.picture)) lines.push(pictureNotes.get(raw.picture));
    if (!lines.length) return notes;
    return { ...notes, unchecked: [...lines, notes?.unchecked].filter(Boolean).join(' ') };
}
