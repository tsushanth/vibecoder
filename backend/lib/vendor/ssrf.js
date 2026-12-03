// SSRF guard: decides whether the proxy may fetch a URL. Web-standard APIs only (runs on Node and Deno).
// `resolve(hostname) -> Promise<string[]>` is injected so DNS can be faked in tests and real in the edge function.

const BLOCKED_SUFFIXES = ['.internal', '.local', '.localhost', '.lan', '.home', '.corp'];

function v4Parts(ip) {
    const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(ip);
    if (!m) return null;
    const p = m.slice(1).map(Number);
    return p.every((n) => n <= 255) ? p : null;
}

function privateV4([a, b]) {
    return a === 0 || a === 10 || a === 127 || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31)
        || (a === 192 && b === 168) || (a === 100 && b >= 64 && b <= 127) || (a === 192 && b === 0) || (a === 198 && (b === 18 || b === 19)) || a >= 224;
}

// Expands an IPv6 literal to its eight 16-bit groups (an embedded dotted IPv4 tail counts as two groups). null when it is not one.
function v6Groups(ip) {
    let s = ip;
    const tail = /(\d{1,3}(?:\.\d{1,3}){3})$/.exec(s);
    if (tail) {
        const p = v4Parts(tail[1]);
        if (!p) return null;
        s = `${s.slice(0, tail.index)}${((p[0] << 8) | p[1]).toString(16)}:${((p[2] << 8) | p[3]).toString(16)}`;
    }
    const halves = s.split('::');
    if (halves.length > 2) return null;
    const side = (t) => (t === '' ? [] : t.split(':'));
    const head = side(halves[0]); const rest = halves.length === 2 ? side(halves[1]) : [];
    const fill = halves.length === 2 ? 8 - head.length - rest.length : 0;
    if (fill < (halves.length === 2 ? 1 : 0)) return null;
    const all = [...head, ...Array(fill).fill('0'), ...rest];
    if (all.length !== 8 || !all.every((g) => /^[0-9a-f]{1,4}$/.test(g))) return null;
    return all.map((g) => parseInt(g, 16));
}

export function isPrivateAddress(raw) {
    const ip = String(raw).replace(/^\[|\]$/g, '').toLowerCase();
    const v4 = v4Parts(ip);
    if (v4) return privateV4(v4);
    if (!ip.includes(':')) return true; // not an address we understand: refuse
    const g = v6Groups(ip);
    if (!g) return true;
    const high = g.slice(0, 5).every((x) => x === 0);
    if (high && g[5] === 0xffff) return privateV4([g[6] >> 8, g[6] & 255, g[7] >> 8, g[7] & 255]); // IPv4-mapped: judge the IPv4 address inside
    if (high && g[5] === 0) return true;                                                          // ::/96 (unspecified, loopback, IPv4-compatible)
    if (g[0] === 0x64 && g[1] === 0xff9b) return true;                                            // NAT64 64:ff9b::/96 and 64:ff9b:1::/48
    if (g[0] === 0x2002) return true;                                                             // 6to4 2002::/16 (embeds any IPv4 address)
    if (g[0] === 0x2001 && (g[1] === 0 || g[1] === 0x0db8)) return true;                          // Teredo 2001::/32 and documentation 2001:db8::/32
    return (g[0] & 0xfe00) === 0xfc00 || (g[0] & 0xffc0) === 0xfe80 || (g[0] & 0xffc0) === 0xfec0 || (g[0] & 0xff00) === 0xff00; // fc00::/7, fe80::/10, fec0::/10, multicast
}

/** Returns { ok: true } or { ok: false, reason }. Never makes the request itself. */
export async function checkUrl(input, { resolve }) {
    let u;
    try { u = new URL(String(input)); } catch { return { ok: false, reason: 'unparseable url' }; }
    if (u.protocol !== 'https:') return { ok: false, reason: 'only https is allowed' };
    if (u.username || u.password) return { ok: false, reason: 'credentials in url are not allowed' };
    if (u.port && u.port !== '443') return { ok: false, reason: 'only port 443 is allowed' };
    const host = u.hostname.toLowerCase().replace(/\.$/, '');
    if (host === 'localhost' || BLOCKED_SUFFIXES.some((s) => host.endsWith(s))) return { ok: false, reason: 'internal hostname' };
    if (!host.includes('.') && !host.startsWith('[')) return { ok: false, reason: 'single-label hostname' };
    // the URL parser has already normalised decimal, hex and octal forms to dotted quads
    if (v4Parts(host) || host.startsWith('[')) {
        return isPrivateAddress(host) ? { ok: false, reason: 'private or reserved address' } : { ok: true };
    }
    let addrs;
    try { addrs = await resolve(host); } catch { return { ok: false, reason: 'dns resolution failed' }; }
    if (!addrs?.length) return { ok: false, reason: 'hostname did not resolve' };
    if (addrs.some(isPrivateAddress)) return { ok: false, reason: 'resolves to a private or reserved address' };
    return { ok: true };
}
