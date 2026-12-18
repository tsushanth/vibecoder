// What the build server's headless browser check of a new app came to (worker/lib/browsercheck.js checkSummary), kept on the
// project row in `build_check` (migration 20261218000100). The worker is trusted, but the value is still reduced to a fixed shape
// so nothing else is ever stored. Data only: it never changes whether the app ships or what anyone sees.

const RESULTS = new Set(['passed', 'failed', 'unavailable', 'not_run']);
const REASONS = new Set(['no_browser', 'no_library', 'timeout', 'harness', 'static_checks']);

/** The stored shape, or null when the worker sent nothing usable (an older worker sends nothing). */
export function normalizeBuildCheck(raw, { now = () => new Date() } = {}) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw) || !RESULTS.has(raw.browser)) return null;
    const unresolved = Number.isInteger(raw.unresolved) && raw.unresolved > 0 ? Math.min(raw.unresolved, 99) : 0;
    return { browser: raw.browser, ...(REASONS.has(raw.reason) && { reason: raw.reason }), unresolved, at: now().toISOString() };
}

/** Best effort, after the row is ready: a missing column (migration not applied) or any error is logged and never fails the build. */
export async function storeBuildCheck(supabase, projectId, raw) {
    const check = normalizeBuildCheck(raw);
    if (!check) return false;
    try {
        const { error } = await supabase.from('projects').update({ build_check: check }).eq('id', projectId);
        if (error) { console.warn(`[build-check] not stored code=${error.code || 'none'}`); return false; }
        console.log(`[build-check] ${projectId} browser=${check.browser}${check.reason ? ` reason=${check.reason}` : ''} unresolved=${check.unresolved}`);
        return true;
    } catch (e) {
        console.warn(`[build-check] not stored: ${e?.name || 'error'}`);
        return false;
    }
}
