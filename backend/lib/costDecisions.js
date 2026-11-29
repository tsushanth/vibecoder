// Persists what the cost guard refused (mode enforce) or WOULD have refused (mode report) as `rate_limited` usage events, so the
// rollout questions ("who would be blocked, on which route, on which app version?") are answered from data that survives deploys
// and restarts, not from in-memory counters. No ids beyond the person's own user id (when the route knows it), no tokens, no
// addresses, no prompts. Throttled per (route, decision, mode): one row per 5 s carrying `count` = decisions since the last row, so
// a flood cannot flood the table.
import { clientVersion } from './generateAuth.js';
import { sourceFromRequest } from './appEvents.js';

const STATUS = { ip_limit: 429, user_hourly: 429, user_daily: 429, daily_capacity: 429, paused: 503, budget_unavailable: 503, budget_unavailable_open: 200, auth_required: 401, identity_mismatch: 403, auth_unavailable: 503 };

export function decisionSink(events, { now = () => Date.now(), everyMs = 5000 } = {}) {
    const last = new Map(); // key -> { at, pending }
    return ({ kind, decision, mode, req }) => {
        const key = `${kind}|${decision}|${mode}`;
        const st = last.get(key) || { at: -Infinity, pending: 0 };
        st.pending += 1;
        last.set(key, st);
        if (now() - st.at < everyMs) return;
        const count = st.pending; st.at = now(); st.pending = 0;
        if (last.size > 500) last.delete(last.keys().next().value);
        const version = clientVersion(req);
        events.emit('rate_limited', {
            props: {
                cap: decision, route: kind, mode: mode === 'kill_switch' ? 'enforce' : mode, status: STATUS[decision], count,
                source: sourceFromRequest(req), ...(version && { app_version: version }),
            },
        });
    };
}
