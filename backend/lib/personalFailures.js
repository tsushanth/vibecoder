// One person's failing builds and refused actions, told to the failure reporter, so the owner sees "this account's build failed 4 times"
// in the daily digest instead of four anonymous reports. Never mailed one by one. The account id is sent only with REPORT_USER_REF=1.
import { createUserFailures } from './userFailures.js';
import { reportUserFailure } from './failureReporter.js';

// Usage events that say how something a person asked for ended. A build that never finishes is closed by the stuck-build cleanup as build_failed.
const FAILED = { build_failed: 'build', build_refused: 'build', tweak_failed: 'change', export_failed: 'android_export' };
const WORKED = { build_ready: 'build', answer_shown: 'build', question_shown: 'build', tweak_ready: 'change', tweak_unchanged: 'change', export_ready: 'android_export' };
const flowOf = (flow, props) => (props?.build_kind === 'tweak' ? 'change' : flow);

export function createPersonalFailures({ report = reportUserFailure, sendRef } = {}) {
    const people = createUserFailures({
        report,
        userOf: (req) => req.authUserId, // the verified caller of a write request (lib/ensureUserRow.js)
        skip: /^\/api\/(events|visits|auth\/push-token|suggestions)(\/|$)/, // sent by the apps on their own, not by a person
        ...(sendRef && { sendRef }),
    });

    /** Called with every usage event (lib/appEventsInstance.js). Props are closed codes there. */
    function fromEvent(event, { userId, props } = {}) {
        if (FAILED[event]) {
            const why = props?.reason || props?.error_code;
            people.refused(userId, flowOf(FAILED[event], props), `${event.toUpperCase()}${why ? ` ${why}` : ''}`, { ...(props?.status && { status: String(props.status) }) });
        } else if (WORKED[event]) people.succeeded(userId, flowOf(WORKED[event], props), { always: true });
    }
    return { ...people, fromEvent };
}

export const personalFailures = createPersonalFailures();
