// Fetches a business's own public pages, politely and safely. Every request:
//  - goes through the platform SSRF guard (https only, port 443, no credentials, no private or reserved addresses, DNS checked),
//    and so does every redirect hop (redirects are followed by hand, at most 3, and only within the same site);
//  - is checked against the site's robots.txt first (an unreachable robots.txt counts as "do not crawl": the safe side);
//  - waits so that no host gets more than one request per second from this process (robots.txt itself counts as a request);
//  - reads at most 400 KB of HTML or text, with a timeout, and sends a plain identifying User-Agent.
// fetch, DNS and the clock are injected so nothing here touches a network in a test.
import { checkUrl } from '../vibe-proxy/ssrf.js';
import { parseRobots, ALLOW_ALL, DENY_ALL } from './robots.js';

export const USER_AGENT = 'VibeBuildVerify/1.0 (+https://vibebuild.cc)';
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

async function readCapped(res, max) {
    const reader = res.body?.getReader?.();
    if (!reader) { const t = await res.text(); return t.length > max ? t.slice(0, max) : t; }
    const chunks = []; let total = 0;
    for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        total += value.byteLength;
        if (total > max) { chunks.push(value.slice(0, value.byteLength - (total - max))); reader.cancel().catch(() => {}); break; }
        chunks.push(value);
    }
    return new TextDecoder().decode(Buffer.concat(chunks.map((c) => Buffer.from(c))));
}

const sameSite = (a, b) => a.replace(/^www\./, '') === b.replace(/^www\./, '');

export function createCrawler({ fetchImpl, resolve, pacer = createHostPacer(), timeoutMs = 10_000, userAgent = USER_AGENT } = {}) {
    if (typeof fetchImpl !== 'function' || typeof resolve !== 'function') throw new Error('crawler needs fetchImpl and resolve');
    const robotsCache = new Map(); // origin -> Promise<robots>

    async function rawGet(url) {
        const ctrl = new AbortController();
        const timer = setTimeout(() => ctrl.abort(), timeoutMs);
        try {
            const res = await fetchImpl(url, { method: 'GET', redirect: 'manual', headers: { 'user-agent': userAgent, accept: 'text/html,text/plain;q=0.9,*/*;q=0.1' }, signal: ctrl.signal });
            return res;
        } finally { clearTimeout(timer); }
    }

    async function robotsFor(u) {
        const origin = u.origin;
        if (!robotsCache.has(origin)) {
            robotsCache.set(origin, (async () => {
                const robotsUrl = `${origin}/robots.txt`;
                const guard = await checkUrl(robotsUrl, { resolve });
                if (!guard.ok) return DENY_ALL;
                await pacer.wait(u.hostname);
                try {
                    const res = await rawGet(robotsUrl);
                    if (res.status >= 500) return DENY_ALL;                                  // unreachable: do not crawl (RFC 9309 section 2.3.1.4)
                    if (res.status === 429) return DENY_ALL;
                    if (res.status >= 300 && res.status < 400) return DENY_ALL;                // we do not follow robots.txt redirects: unclear, so do not crawl
                    if (res.status >= 400) return ALLOW_ALL;                                   // no robots.txt
                    return parseRobots(await readCapped(res, 200_000));
                } catch { return DENY_ALL; }
            })());
        }
        return robotsCache.get(origin);
    }

    /** Returns { ok:true, url, text } or { ok:false, reason }. Never throws. */
    async function get(input) {
        let u;
        try { u = new URL(String(input)); } catch { return { ok: false, reason: 'bad_url' }; }
        const startHost = u.hostname.toLowerCase();
        for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
            const guard = await checkUrl(u.toString(), { resolve });
            if (!guard.ok) return { ok: false, reason: 'blocked_host' };
            if (!sameSite(u.hostname.toLowerCase(), startHost)) return { ok: false, reason: 'cross_site_redirect' };
            const robots = await robotsFor(u);
            if (!robots.allowed(`${u.pathname}${u.search}`)) return { ok: false, reason: 'robots_disallowed' };
            await pacer.wait(u.hostname.toLowerCase());
            let res;
            try { res = await rawGet(u.toString()); } catch { return { ok: false, reason: 'fetch_failed' }; }
            if (res.status >= 300 && res.status < 400) {
                const loc = res.headers.get('location');
                if (!loc || hop === MAX_REDIRECTS) return { ok: false, reason: 'redirect_blocked' };
                try { u = new URL(loc, u); } catch { return { ok: false, reason: 'redirect_blocked' }; }
                continue;
            }
            if (res.status >= 400) return { ok: false, reason: `http_${res.status}` };
            const type = String(res.headers.get('content-type') || '').toLowerCase();
            if (type && !/^(text\/|application\/xhtml)/.test(type)) return { ok: false, reason: 'not_text' };
            try { return { ok: true, url: u.toString(), text: await readCapped(res, MAX_BYTES) }; } catch { return { ok: false, reason: 'fetch_failed' }; }
        }
        return { ok: false, reason: 'redirect_blocked' };
    }
    return { get };
}
