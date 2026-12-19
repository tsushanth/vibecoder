// A change that failed and committed nothing does not count against the person's changes (owner, 19 Dec 2026; #483).
// This is the person's allowance (subscription_usage), never our spend: the cost guard and the monthly budget are not touched.

/** Wraps a give-back so it runs at most once per request, however many failure paths call it. Concurrent calls share one run. */
export function onceRefund(giveBack) {
    let done = null;
    const refund = () => {
        if (!done) done = Promise.resolve().then(giveBack).then(() => true, (e) => { console.warn(`[allowance] give-back failed: ${String(e?.message || e).slice(0, 120)}`); return false; });
        return done;
    };
    refund.given = () => done !== null;
    return refund;
}

/**
 * Whether a change that ended without a result is given back. Only when the worker itself reported the failure AND said nothing
 * reached the app's repo (committed === false, sent by the worker since #483). A dropped stream, a worker that did not say, or one
 * that committed before failing keeps the change counted: the app may have changed.
 */
export const refundsFailedChange = (trace) => !!trace && !!trace.workerError && trace.workerCommitted === false;
