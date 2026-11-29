// Fetches a business's own public pages, politely and safely. Every request:
//  - goes through the platform SSRF guard (https only, port 443, no credentials, no private or reserved addresses, DNS checked),
//    and so does every redirect hop (redirects are followed by hand, at most 3, and only within the same site). In production the
//    fetch itself is the pinned fetch (pinnedFetch.js), which connects to the very address that was checked, so the answer cannot
//    change between the check and the connection;
//  - is checked against the site's robots.txt first (an unreachable or oversize robots.txt means "do not crawl": the safe side;
//    that answer is remembered only briefly, a good one for longer, and the memory is bounded);
//  - waits so that no host gets more than one request per second from this process (robots.txt itself counts as a request);
//  - has ONE deadline that covers the response headers AND the body, plus an optional overall signal (the deadline of the whole find),
//    reads at most 400 KB of HTML or text, and sends a plain identifying User-Agent.
// fetch, DNS and the clock are injected so nothing here touches a network in a test.
import { checkUrl } from '../vibe-proxy/ssrf.js';
import { parseRobots, ALLOW_ALL, DENY_ALL, MAX_ROBOTS_BYTES } from './robots.js';

export const DEFAULT_USER_AGENT = 'VibeBuildVerify/1.0 (+https://vibebuild.cc/verify-bot)';
export const USER_AGENT = DEFAULT_USER_AGENT;
const MAX_BYTES = 400_000;
const MAX_REDIRECTS = 3;
const MIN_INTERVAL_MS = 1000;

/** One request per host per second. A slot is reserved synchronously, so concurrent callers queue instead of racing. */
export function createHostPacer({ now = () => Date.now(), sleep = (ms) => new Promise((r) => setTimeout(r, ms)), minIntervalMs = MIN_INTERVAL_MS, maxHosts = 2000 } = {}) {
    const next = new Map();
    return {
        async wait(host) {
            const t = now();
            const at = Math.max(t, next.get(host) ?? 0);
            next.delete(host); next.set(host, at + minIntervalMs);
            while (next.size > maxHosts) next.delete(next.keys().next().value);
            if (at > t) await sleep(at - t);
        },
    };
}

class Stop extends Error { constructor(kind) { super(kind); this.kind = kind; } } // 'deadline' (overall signal) or 'timeout' (this request)

/** Reads up to `max` bytes. { text, over } where over means the body was longer than max. Stops reading at once past max. */
async function readCapped(res, max) {
    const reader = res.body?.getReader?.();
    if (!reader) { const t = await res.text(); return { text: t.slice(0, max), over: t.length > max }; }
    const chunks = []; let total = 0; let over = false;
    for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        total += value.byteLength;
        if (total > max) { chunks.push(value.slice(0, value.byteLength - (total - max))); over = true; reader.cancel().catch(() => {}); break; }
        chunks.push(value);
    }
    return { text: new TextDecoder().decode(Buffer.concat(chunks.map((c) => Buffer.from(c)))), over };
}

const sameSite = (a, b) => a.replace(/^www\./, '') === b.replace(/^www\./, '');

export function createCrawler({
    fetchImpl, resolve, pacer = createHostPacer(), timeoutMs = 10_000, userAgent = DEFAULT_USER_AGENT, now = () => Date.now(),
    maxRobotsOrigins = 500, robotsOkTtlMs = 30 * 60_000, robotsDenyTtlMs = 2 * 60_000,
} = {}) {
    if (typeof fetchImpl !== 'function' || typeof resolve !== 'function') throw new Error('crawler needs fetchImpl and resolve');
    const robotsCache = new Map(); // origin -> { value, until }

    /**
     * One GET with a single deadline over headers and body. `onResponse(res)` decides what to read; it runs inside the deadline.
     * Throws Stop('deadline') when the overall signal fired, Stop('timeout') when this request ran out of time.
     */
    async function timed(url, outer, onResponse) {
        if (outer?.aborted) throw new Stop('deadline');
        const ctrl = new AbortController();
        const timer = setTimeout(() => ctrl.abort(new Stop('timeout')), timeoutMs);
        const relay = () => ctrl.abort(new Stop('deadline'));
        outer?.addEventListener('abort', relay, { once: true });
        const stopped = new Promise((_, reject) => ctrl.signal.addEventListener('abort', () => reject(ctrl.signal.reason instanceof Stop ? ctrl.signal.reason : new Stop('timeout')), { once: true }));
        stopped.catch(() => {});
        try {
            return await Promise.race([(async () => {
                const res = await fetchImpl(url, { method: 'GET', redirect: 'manual', headers: { 'user-agent': userAgent, accept: 'text/html,text/plain;q=0.9,*/*;q=0.1' }, signal: ctrl.signal });
                return onResponse(res);
            })(), stopped]);
        } finally {
            clearTimeout(timer); outer?.removeEventListener('abort', relay);
            ctrl.abort(new Stop('timeout'));   // releases the socket of anything still open
        }
    }

    async function loadRobots(u, outer) {
        const robotsUrl = `${u.origin}/robots.txt`;
        const guard = await checkUrl(robotsUrl, { resolve });
        if (!guard.ok) return { value: DENY_ALL, ttl: robotsDenyTtlMs };
        await pacer.wait(u.hostname);
        try {
            return await timed(robotsUrl, outer, async (res) => {
                if (res.status >= 500 || res.status === 429) return { value: DENY_ALL, ttl: robotsDenyTtlMs };   // unreachable: do not crawl (RFC 9309 2.3.1.4)
                if (res.status >= 300 && res.status < 400) return { value: DENY_ALL, ttl: robotsDenyTtlMs };     // redirects are not followed: unclear, so do not crawl
                if (res.status >= 400) return { value: ALLOW_ALL, ttl: robotsOkTtlMs };                         // 4xx: no robots.txt (RFC 9309 2.3.1.3)
                const { text, over } = await readCapped(res, MAX_ROBOTS_BYTES);
                if (over) return { value: DENY_ALL, ttl: robotsOkTtlMs };                                       // the rule that matters may be past the cap
                return { value: parseRobots(text), ttl: robotsOkTtlMs };
            });
        } catch (e) {
            if (e instanceof Stop && e.kind === 'deadline') throw e;   // not the site's fault, and not remembered
            return { value: DENY_ALL, ttl: robotsDenyTtlMs };
        }
    }

    async function robotsFor(u, outer) {
        const origin = u.origin; const t = now();
        const hit = robotsCache.get(origin);
        if (hit && hit.until > t) { robotsCache.delete(origin); robotsCache.set(origin, hit); return hit.value; }
        const { value, ttl } = await loadRobots(u, outer);
        robotsCache.delete(origin); robotsCache.set(origin, { value, until: now() + ttl });
        while (robotsCache.size > maxRobotsOrigins) robotsCache.delete(robotsCache.keys().next().value);
        return value;
    }

    /** Returns { ok:true, url, text } or { ok:false, reason }. Never throws. opts.signal: the overall deadline of the whole find. */
    async function get(input, { signal } = {}) {
        let u;
        try { u = new URL(String(input)); } catch { return { ok: false, reason: 'bad_url' }; }
        const startHost = u.hostname.toLowerCase();
        try {
            for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
                if (signal?.aborted) return { ok: false, reason: 'deadline' };
                const guard = await checkUrl(u.toString(), { resolve });
                if (!guard.ok) return { ok: false, reason: 'blocked_host' };
                if (!sameSite(u.hostname.toLowerCase(), startHost)) return { ok: false, reason: 'cross_site_redirect' };
                const robots = await robotsFor(u, signal);
                if (!robots.allowed(`${u.pathname}${u.search}`)) return { ok: false, reason: 'robots_disallowed' };
                await pacer.wait(u.hostname.toLowerCase());
                let out;
                try {
                    out = await timed(u.toString(), signal, async (res) => {
                        if (res.status >= 300 && res.status < 400) return { redirect: res.headers.get('location') };
                        if (res.status >= 400) return { fail: `http_${res.status}` };
                        const type = String(res.headers.get('content-type') || '').toLowerCase();
                        if (type && !/^(text\/|application\/xhtml)/.test(type)) return { fail: 'not_text' };
                        return { text: (await readCapped(res, MAX_BYTES)).text };
                    });
                } catch (e) {
                    if (e instanceof Stop && e.kind === 'deadline') return { ok: false, reason: 'deadline' };
                    return { ok: false, reason: 'fetch_failed' };
                }
                if (out.fail) return { ok: false, reason: out.fail };
                if (out.redirect !== undefined) {
                    if (!out.redirect || hop === MAX_REDIRECTS) return { ok: false, reason: 'redirect_blocked' };
                    try { u = new URL(out.redirect, u); } catch { return { ok: false, reason: 'redirect_blocked' }; }
                    continue;
                }
                return { ok: true, url: u.toString(), text: out.text };
            }
        } catch (e) {
            if (e instanceof Stop) return { ok: false, reason: 'deadline' };
            return { ok: false, reason: 'fetch_failed' };
        }
        return { ok: false, reason: 'redirect_blocked' };
    }
    return { get };
}
