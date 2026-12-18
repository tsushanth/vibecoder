// What the build server's headless browser check of a new app came to (worker/lib/browsercheck.js checkSummary), kept on the
// project row in `build_check` (migration 20261218000100). The worker is trusted, but the value is still reduced to a fixed shape
// so nothing else is ever stored. Data only: it never changes whether the app ships or what anyone sees.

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
    if (!check) return false;
    try {
        const { error } = await supabase.from('projects').update({ build_check: check }).eq('id', projectId);
        if (error) { console.warn(`[build-check] not stored code=${error.code || 'none'}`); return false; }
        console.log(`[build-check] ${projectId} browser=${check.browser || 'none'}${check.reason ? ` reason=${check.reason}` : ''} unresolved=${check.unresolved ?? 0}${check.selfTest ? ` selfTest=${check.selfTest.items.map((i) => `${i.id}:${i.status}`).join(',') || 'not_run'}` : ''}`);
        return true;
    } catch (e) {
        console.warn(`[build-check] not stored: ${e?.name || 'error'}`);
        return false;
    }
}
