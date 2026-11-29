// In-memory sliding-window limiter. Per process: counts reset when the process restarts or is replaced.
export function createWindowLimiter({ windowMs, max, maxKeys = 10_000, now = () => Date.now() }) {
    const events = new Map(); // key -> ascending timestamps within the window

    const prune = (key) => {
        const list = events.get(key);
        if (!list) return null;
        const cutoff = now() - windowMs;
        let i = 0;
        while (i < list.length && list[i] <= cutoff) i += 1;
        if (i) list.splice(0, i);
        if (!list.length) { events.delete(key); return null; }
        return list;
    };

    return {
        /** Records an event and returns true if it is within the limit; a refused event is not recorded. `limit` overrides max for this call. */
        hit(key, limit = max) {
            const list = prune(key) || [];
            if (list.length >= limit) return false;
            list.push(now());
            events.delete(key); events.set(key, list); // most recently used last
            while (events.size > maxKeys) events.delete(events.keys().next().value);
            return true;
        },
        /** Takes back the newest event of a key (a request that was admitted but never started its work). */
        release(key) {
            const list = events.get(key);
            if (!list) return;
            list.pop();
            if (!list.length) events.delete(key);
        },
        count(key) { return prune(key)?.length || 0; },
        /** Milliseconds until `key` has room for one more event under `limit` (default max); 0 when it already has. */
        retryAfterMs(key, limit = max) {
            const list = prune(key);
            return list && list.length >= limit ? Math.max(0, list[list.length - limit] + windowMs - now()) : 0;
        },
        size() { return events.size; },
        sweep() { for (const key of [...events.keys()]) prune(key); },
    };
}
