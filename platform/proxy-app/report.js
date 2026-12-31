// Alerts from the proxy go to the same place as the VibeBuild backend's (backend/lib/failureReporter.js): the app-failure-reporter
// Worker, which dedupes and emails the owner. Fire-and-forget: never throws, never blocks a request. Silent in tests and when
// FAILURE_REPORTER_DISABLED=1, and when the FAILURE_REPORTER_KEY secret is not set (the alert is then only in the log).
// Never pass user content (prompts, emails) as message or context.
const DEFAULT_URL = 'https://app-failure-reporter.t-sushanth.workers.dev/v1/report';

export function createReporter({ env = process.env, fetchImpl = globalThis.fetch, sink = null } = {}) {
    const url = env.FAILURE_REPORTER_URL || DEFAULT_URL;
    const key = env.FAILURE_REPORTER_KEY || '';
    const disabled = !key || env.FAILURE_REPORTER_DISABLED === '1' || env.NODE_ENV === 'test' || !!env.NODE_TEST_CONTEXT;
    const version = env.FLY_IMAGE_REF || 'unknown';
    return function report(flow, message, context = {}) {
        if (sink) { try { sink({ kind: 'failure', flow, message, context }); } catch { /* never throws */ } return; }
        if (disabled || typeof fetchImpl !== 'function') return;
        void Promise.resolve().then(() => fetchImpl(url, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', 'X-Report-Key': key },
            body: JSON.stringify({ kind: 'failure', platform: 'vibe-proxy', version, flow, message, stack: '', context }),
            signal: AbortSignal.timeout(5000),
        })).catch(() => {});
    };
}

// ---------------------------------------------------------------------------------------------------------------------------------
// Server errors (kind backend_error) and crashes. One report per 5xx the proxy answers (server.js `send`), per thrown handler error
// (the same report: the handler's catch answers 500), per unhandled rejection and per failed jobs tick. Flow is METHOD + route
// TEMPLATE (`POST /:app/ai`), never the raw path. Never request bodies, query strings, headers, IPs, emails, tokens or prompts:
// the message is the status, the error class and its first line (redacted, <= 200 chars); the stack keeps frames only.

/** Emails, bearer/basic credentials, key-like strings, long digit runs (phone numbers, ids) and query strings removed. */
export function redact(s) {
    return String(s ?? '')
        .replace(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g, '[email]')
        .replace(/\b(Bearer|Basic)\s+\S+/gi, '$1 [redacted]')
        .replace(/\b(?:sk|pk|rk|whsec|afr|key|tok)[-_][A-Za-z0-9_-]{6,}/gi, '[secret]')
        .replace(/[A-Za-z0-9+_-]{32,}={0,2}/g, '[token]')
        .replace(/\+?\d[\d ().-]{6,}\d/g, '[number]')
        .replace(/\?[^\s"']*/g, '?[query]');
}

/** "ErrorClass: first line of the message", redacted and clipped to 200 characters. */
export function errorLine(err) {
    const name = err instanceof Error ? (typeof err.name === 'string' && err.name ? err.name : 'Error') : 'Error';
    const raw = err instanceof Error ? err.message : (err && typeof err === 'object' && typeof err.message === 'string' ? err.message : String(err ?? ''));
    const first = redact(String(raw).split('\n')[0]).trim();
    const clipped = first.length > 200 ? `${first.slice(0, 200)}...` : first;
    return clipped ? `${String(name).slice(0, 40)}: ${clipped}` : String(name).slice(0, 40);
}

/** Stack frames only (the "at ..." lines: no message, so nothing a request carried), <= 4000 characters. */
export function stackFrames(err) {
    const s = err instanceof Error && typeof err.stack === 'string' ? err.stack : '';
    // frames carry file paths and line numbers only; emails and query strings are still removed
    return s.split('\n').filter((l) => /^\s+at /.test(l))
        .map((l) => l.replace(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g, '[email]').replace(/\?[^\s)]*/g, '')).join('\n').slice(0, 4000);
}

const inTestRunner = (env) => !!(env.VITEST || env.JEST_WORKER_ID || env.NODE_TEST_CONTEXT) || env.NODE_ENV === 'test';

export function createErrorReporter({ env = process.env, fetchImpl = globalThis.fetch, sink = null } = {}) {
    const url = env.FAILURE_REPORTER_URL || DEFAULT_URL;
    const key = env.FAILURE_REPORTER_KEY || '';
    const disabled = !key || env.FAILURE_REPORTER_DISABLED === '1' || inTestRunner(env);
    const version = env.FLY_IMAGE_REF || 'unknown';
    function post(body, timeoutMs) {
        const full = { platform: 'backend', version, ...body };
        if (sink) { try { sink(full); } catch { /* never throws */ } return Promise.resolve(); }
        if (disabled || typeof fetchImpl !== 'function') return Promise.resolve();
        return Promise.resolve().then(() => fetchImpl(url, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', 'X-Report-Key': key },
            body: JSON.stringify(full),
            signal: AbortSignal.timeout(timeoutMs),
        })).then(() => {}, () => {});
    }
    return {
        /** A 5xx answered by the proxy. err is the thrown error when there was one; else the message names the status only. */
        http({ method, flow, status, err = null, requestId = '', note = '' }) {
            try {
                const what = err ? errorLine(err) : (note || 'server error response');
                void post({ kind: 'backend_error', flow: `${method} ${flow}`, message: `HTTP ${status}: ${what}`.slice(0, 260), stack: err ? stackFrames(err) : '', context: { status: String(status), request_id: String(requestId) } }, 5000);
            } catch { /* reporting never affects a response */ }
        },
        /** An error outside any request: an unhandled rejection, a failed jobs tick. */
        process(event, err, flow = `process ${event}`) {
            try { void post({ kind: 'backend_error', flow, message: `${event}: ${errorLine(err)}`, stack: stackFrames(err), context: { status: 'none', source: 'process' } }, 5000); } catch { /* never throws */ }
        },
        /** The process is about to exit: await this (2.5 s at most) before process.exit. */
        crash(event, err) {
            try { return post({ kind: 'crash', flow: `process ${event}`, message: `${event}: ${errorLine(err)}`, stack: stackFrames(err), context: {} }, 2500); } catch { return Promise.resolve(); }
        },
    };
}
