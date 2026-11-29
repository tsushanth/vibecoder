// A fetch for untrusted websites that closes the DNS-rebinding gap: the host is resolved ONCE here, every answer is checked against the
// platform SSRF rules, and the connection is made to exactly that address (TLS still verifies the certificate against the real host
// name, because servername stays the host). The normal fetch resolves a second time when it connects, so a name that answered with a
// public address for the check and a private one for the connection would get through; this one cannot.
// Same shape as fetch for what the crawler uses: (url, { method, headers, signal, redirect }) -> Response; redirects are never followed.
import https from 'node:https';
import { Readable } from 'node:stream';
import { isPrivateAddress } from '../vibe-proxy/ssrf.js';

const NO_BODY = new Set([101, 204, 205, 304]);

export function createPinnedFetch({ resolve, request = https.request } = {}) {
    if (typeof resolve !== 'function') throw new Error('pinned fetch needs resolve');
    return async function pinnedFetch(input, init = {}) {
        const u = new URL(String(input));
        if (u.protocol !== 'https:' || (u.port && u.port !== '443') || u.username || u.password) throw new TypeError('pinned fetch: https on 443 only');
        const host = u.hostname.replace(/^\[|\]$/g, '');
        let addrs;
        if (/^[0-9.]+$/.test(host) || host.includes(':')) addrs = [host];
        else { addrs = await resolve(host); }
        if (!Array.isArray(addrs) || !addrs.length || addrs.some((a) => isPrivateAddress(a))) throw new TypeError('pinned fetch: destination not allowed');
        const address = addrs[0];
        const family = address.includes(':') ? 6 : 4;
        if (init.signal?.aborted) throw init.signal.reason ?? new Error('aborted');
        return new Promise((resolveRes, reject) => {
            const req = request({
                protocol: 'https:', host: u.hostname, port: 443, path: `${u.pathname}${u.search}`, method: init.method || 'GET', headers: init.headers || {},
                servername: host.includes(':') || /^[0-9.]+$/.test(host) ? undefined : host,
                lookup: (_h, opts, cb) => (opts && opts.all ? cb(null, [{ address, family }]) : cb(null, address, family)),   // the pinned answer, whatever DNS says now
            });
            const onAbort = () => { req.destroy(init.signal.reason instanceof Error ? init.signal.reason : new Error('aborted')); };
            init.signal?.addEventListener('abort', onAbort, { once: true });
            req.on('error', (e) => { init.signal?.removeEventListener('abort', onAbort); reject(e); });
            req.on('response', (res) => {
                const headers = new Headers();
                for (const [k, v] of Object.entries(res.headers)) { if (Array.isArray(v)) v.forEach((x) => headers.append(k, x)); else if (v !== undefined) headers.set(k, String(v)); }
                res.on('close', () => init.signal?.removeEventListener('abort', onAbort));
                resolveRes(new Response(NO_BODY.has(res.statusCode) ? null : Readable.toWeb(res), { status: res.statusCode, headers }));
            });
            req.end();
        });
    };
}
