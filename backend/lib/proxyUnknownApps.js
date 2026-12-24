// Apps the platform proxy answered 404 unknown_app for, remembered for a while so the 15-minute tier sweep does not ask again.
// On 2026-12-24 all 325 such apps were sites published before the proxy existed (2026-10-05) and never re-published: their code
// cannot call vibe.api/db/auth, so there is nothing to sync. Any registration (registerDeployedApp, syncCustomDomain) forgets the
// app at once, so a re-published app is swept on the next pass; the TTL only bounds how stale a miss can be. In memory per machine:
// a restart starts empty and costs one check per app.
export const UNKNOWN_APP_TTL_MS = 24 * 60 * 60_000;

export function createUnknownApps({ ttlMs = UNKNOWN_APP_TTL_MS, now = () => Date.now(), max = 20_000 } = {}) {
    const until = new Map();
    return {
        /** true while a 404 for this app is fresh */
        has(appId) {
            const t = until.get(appId);
            if (t === undefined) return false;
            if (t > now()) return true;
            until.delete(appId);
            return false;
        },
        add(appId) {
            if (until.size >= max && !until.has(appId)) until.delete(until.keys().next().value);
            until.set(appId, now() + ttlMs);
        },
        forget(appId) { until.delete(appId); },
        get size() { return until.size; },
    };
}

/** Shared by the tier sweep (reads, adds) and the app registry (forgets on registration). */
export const unknownApps = createUnknownApps();
