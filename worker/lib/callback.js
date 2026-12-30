import { reportFailure } from './failureReporter.js';

// A 502/503/504 comes from Fly's proxy while the API machine restarts (a deploy): the API never saw the request, so asking again is
// safe. 2026-12-25 22:11 UTC one finished build's "ready" was lost this way during an API deploy (worker:callback_failed, HTTP 502)
// and the person waited for the cleanup to fail a build that had worked. A connection that never opened (fetch failed) is the same.
// A timeout is not retried: the API may have saved the result and only the answer was slow.
const RETRY_STATUS = new Set([502, 503, 504]);
export const CALLBACK_RETRY_DELAYS_MS = Object.freeze([3000, 10000]);
const sleepMs = (ms) => new Promise((r) => setTimeout(r, ms));

/**
 * POSTs a build result to the API. A non-2xx answer (secret mismatch, API down mid-deploy) used to count as "sent" and the
 * project then sat in 'building' until the cleanup cron failed it. Resolves true on 2xx; a proxy 502/503/504 or a connection that never
 * opened is asked again after 3 s and 10 s; otherwise (or when those fail too) reports once and resolves false.
 * Every failure is also written to the worker's own log with the request id and the HTTP status (the reporter dedupes per hour, so
 * the log is where one build's failed callback can be found; the build server's own copy did this before it moved here).
 */
export async function deliverCallback(url, payload, timeoutMs, outcome, { fetchImpl = fetch, report = reportFailure, requestId = 'callback', log = console.error, retryDelays = CALLBACK_RETRY_DELAYS_MS, sleep = sleepMs } = {}) {
    for (let attempt = 0; ; attempt++) {
        const last = attempt >= retryDelays.length;
        const tries = { ...(attempt > 0 && { attempts: String(attempt + 1) }) };
        try {
            const r = await fetchImpl(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload), signal: AbortSignal.timeout(timeoutMs) });
            if (r.ok) {
                if (attempt > 0) log(`[${requestId}] ${outcome} callback delivered on try ${attempt + 1}`);
                return true;
            }
            log(`[${requestId}] ${outcome} callback rejected: HTTP ${r.status}`);
            if (!last && RETRY_STATUS.has(r.status)) { await sleep(retryDelays[attempt]); continue; }
            report('worker:callback_failed', new Error('build result callback rejected by the API'), { http_status: String(r.status), outcome, ...tries });
        } catch (e) {
            const name = String(e?.name || 'Error').slice(0, 40);
            log(`[${requestId}] ${outcome} callback failed: ${name}`);
            if (!last && name === 'TypeError') { await sleep(retryDelays[attempt]); continue; } // fetch failed: no connection was made
            report('worker:callback_failed', new Error('build result callback could not reach the API'), { error_name: name, outcome, ...tries });
        }
        return false;
    }
}
