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
