// DNS inspection and creator-facing instructions for custom domains. Pure helpers plus one resolver-driven check
// (inspectDns) whose resolver is injected, so tests run with a fake and nothing here ever touches a registrar.
import net from 'net';

// Second-level suffixes where the registrable domain has three labels (foo.co.uk). Not a full public-suffix list: it only
// decides which wording to show (root domain vs subdomain); verification accepts a CNAME or A/AAAA records either way.
const TWO_LEVEL_SUFFIXES = new Set([
    'co.uk', 'org.uk', 'me.uk', 'ac.uk', 'gov.uk', 'com.au', 'net.au', 'org.au', 'co.nz', 'net.nz', 'org.nz',
    'co.in', 'net.in', 'org.in', 'co.jp', 'ne.jp', 'or.jp', 'co.kr', 'com.br', 'com.mx', 'com.ar', 'com.co',
    'co.za', 'com.sg', 'com.hk', 'com.tw', 'com.cn', 'com.tr', 'com.ua', 'co.id', 'co.il', 'com.my', 'com.ph',
    'com.vn', 'com.pk', 'com.ng', 'com.eg', 'co.ke', 'com.pe', 'com.ve', 'com.sa', 'com.pl', 'co.th',
]);

/** Registrable domain (best effort) and whether the name is that root domain itself. */
export function splitDomain(domain) {
    const labels = String(domain || '').toLowerCase().split('.').filter(Boolean);
    const lastTwo = labels.slice(-2).join('.');
    const keep = TWO_LEVEL_SUFFIXES.has(lastTwo) ? 3 : 2;
    const apex = labels.slice(-keep).join('.');
    const isApex = labels.length <= keep;
    const host = isApex ? '@' : labels.slice(0, labels.length - keep).join('.');
    return { apex, isApex, host };
}

// Cloudflare's published proxy ranges. An A/AAAA answer inside them means the record is "proxied" (orange cloud), which hides
// the real target from us and from the certificate authority.
const CF_V4 = [
    '173.245.48.0/20', '103.21.244.0/22', '103.22.200.0/22', '103.31.4.0/22', '141.101.64.0/18', '108.162.192.0/18',
    '190.93.240.0/20', '188.114.96.0/20', '197.234.240.0/22', '198.41.128.0/17', '162.158.0.0/15', '104.16.0.0/13',
    '104.24.0.0/14', '172.64.0.0/13', '131.0.72.0/22',
];
const CF_V6 = ['2400:cb00::/32', '2606:4700::/32', '2803:f800::/32', '2405:b500::/32', '2405:8100::/32', '2a06:98c0::/29', '2c0f:f248::/32'];

const v4ToInt = (ip) => ip.split('.').reduce((n, o) => n * 256 + Number(o), 0);
function inV4(ip, cidr) {
    const [base, bits] = cidr.split('/');
    const size = 2 ** (32 - Number(bits));
    const start = Math.floor(v4ToInt(base) / size) * size;
    const n = v4ToInt(ip);
    return n >= start && n < start + size;
}
function v6ToBig(ip) {
    const [head, tail] = ip.toLowerCase().split('::');
    const left = head ? head.split(':') : [];
    const right = tail ? tail.split(':') : [];
    const groups = tail === undefined ? left : [...left, ...Array(8 - left.length - right.length).fill('0'), ...right];
    return groups.reduce((n, g) => (n << 16n) | BigInt(parseInt(g || '0', 16)), 0n);
}
function inV6(ip, cidr) {
    const [base, bits] = cidr.split('/');
    const shift = 128n - BigInt(bits);
    return (v6ToBig(ip) >> shift) === (v6ToBig(base) >> shift);
}
export function isCloudflareAddress(ip) {
    const v = net.isIP(ip);
    try {
        if (v === 4) return CF_V4.some((c) => inV4(ip, c));
        if (v === 6) return CF_V6.some((c) => inV6(ip, c));
    } catch { /* malformed: not ours to judge */ }
    return false;
}

// ─── Instructions ─────────────────────────────────────────────────────

/**
 * What the creator must add at their DNS provider, written for the three things people get wrong: which host name to type,
 * which record type their provider allows, and what to remove first. `a`/`aaaa` are our public addresses.
 */
export function buildDnsGuide({ domain, cnameTarget, a = [], aaaa = [], txtName, txtValue }) {
    const { apex, isApex, host } = splitDomain(domain);
    const ttl = 300; // seconds; "Auto" is fine where a provider offers it
    const records = isApex
        ? [
            ...a.map((value) => ({ type: 'A', host: '@', fullName: domain, value, ttl })),
            ...aaaa.map((value) => ({ type: 'AAAA', host: '@', fullName: domain, value, ttl })),
        ]
        : [{ type: 'CNAME', host, fullName: domain, value: cnameTarget, ttl }];
    const alternatives = isApex
        ? [{ type: 'ALIAS/ANAME/CNAME-flattening', host: '@', fullName: domain, value: cnameTarget, ttl,
             note: 'Only if your provider offers it. A plain CNAME is not allowed on a root domain.' }]
        : [
            ...a.map((value) => ({ type: 'A', host, fullName: domain, value, ttl })),
            ...aaaa.map((value) => ({ type: 'AAAA', host, fullName: domain, value, ttl })),
        ];
    const notes = [
        `In the "Name" or "Host" field most providers (GoDaddy, Namecheap, Cloudflare, Squarespace) want only the part before ${apex}: type "${host}". Some (Route 53, Google Cloud DNS) want the full name "${domain}".`,
        `Delete any existing A, AAAA or CNAME record on "${host}" first (a parked-page record is the usual blocker). A name cannot hold a CNAME and an A record at once.`,
        'If your provider has a proxy toggle (Cloudflare orange cloud), set it to "DNS only" (grey cloud). A proxied record hides where the name points and the certificate cannot be issued.',
        'Do not use URL forwarding or "redirect" features for this name; they replace the record we need.',
        `Records usually show within 5 minutes and sometimes take up to an hour. ${ttl} seconds (5 minutes) is a good TTL. Use "Check DNS" to see exactly what we can see.`,
    ];
    if (isApex) {
        notes.unshift(`"${domain}" is a root domain. Add the A and AAAA records below (both; AAAA covers phones and networks on IPv6). Simpler: connect "www.${domain}" instead with one CNAME, and forward the root domain to it at your provider.`);
    }
    return {
        kind: isApex ? 'root' : 'subdomain',
        registrable: apex,
        recommended: records,
        alternatives,
        ownershipTxt: txtValue ? { type: 'TXT', host: `_vibebuilder.${host === '@' ? '' : `${host}.`}`.replace(/\.$/, ''), fullName: txtName, value: txtValue, ttl,
            note: 'Optional. Proves you control the name but does not make it point here; you still need the record above.' } : null,
        notes,
    };
}

// ─── DNS inspection ───────────────────────────────────────────────────

const NO_ANSWER = new Set(['ENODATA', 'ENOTFOUND', 'ENOENT']);
const TRANSIENT = new Set(['ETIMEOUT', 'ESERVFAIL', 'ECONNREFUSED', 'EAI_AGAIN', 'ETIMEDOUT']);

async function lookup(fn) {
    try {
        return { records: await fn() };
    } catch (err) {
        const code = err?.code || 'UNKNOWN';
        if (code === 'ENOTFOUND') return { records: [], nxdomain: true };
        if (NO_ANSWER.has(code)) return { records: [] };
        if (TRANSIENT.has(code)) return { records: [], transient: true };
        return { records: [], transient: true };
    }
}

const stripDot = (s) => String(s).toLowerCase().replace(/\.$/, '');

/**
 * Looks at what the world sees for a domain and says exactly what is wrong.
 * @returns {{ domain, isApex, records: {cname:string[],a:string[],aaaa:string[]}, pointsHere:boolean, via:'cname'|'a'|'aaaa'|null,
 *   ownershipTxt:boolean, registered:boolean|null, transient:boolean, problems: Array<{code:string,message:string,fix:string}> }}
 */
export async function inspectDns(domain, { dns, expect }) {
    const { apex, isApex } = splitDomain(domain);
    const normalize = expect.normalizeIp || ((x) => String(x).toLowerCase());
    const want4 = new Set(expect.a.map(normalize));
    const want6 = new Set(expect.aaaa.map(normalize));
    const target = stripDot(expect.cnameTarget);

    const [cn, a4, a6, txt, ns] = await Promise.all([
        lookup(() => dns.resolveCname(domain)),
        lookup(() => dns.resolve4(domain)),
        lookup(() => dns.resolve6(domain)),
        expect.txtName ? lookup(() => dns.resolveTxt(expect.txtName)) : { records: [] },
        lookup(() => dns.resolveNs(apex)),
    ]);

    const cname = cn.records.map(stripDot);
    const a = a4.records;
    const aaaa = a6.records;
    const transient = Boolean(cn.transient || a4.transient || a6.transient);
    const ownershipTxt = (txt.records || []).some((chunks) => chunks.join('').trim() === expect.txtValue);

    const cnameOk = cname.includes(target);
    const aOk = a.some((ip) => want4.has(normalize(ip)));
    const aaaaOk = aaaa.some((ip) => want6.has(normalize(ip)));
    // A CNAME through another name that ends at our addresses also counts: resolve4/6 follow the chain, so what matters is where it lands.
    const landsHere = aOk || aaaaOk;
    const pointsHere = cnameOk || landsHere;
    const via = cnameOk ? 'cname' : aOk ? 'a' : aaaaOk ? 'aaaa' : null;
    const registered = ns.transient ? null : !ns.nxdomain;

    const problems = [];
    const add = (code, message, fix) => problems.push({ code, message, fix });
    const hasAny = cname.length || a.length || aaaa.length;

    if (ns.nxdomain && !hasAny) {
        add('domain_not_registered',
            `"${apex}" does not exist in DNS: it is not registered yet, or its name servers are not set.`,
            `Register ${apex} (or fix its name servers) first, then add the record at the provider that hosts its DNS.`);
    } else if (!hasAny && !transient && !ownershipTxt) {
        add('no_record',
            `No DNS record found for ${domain} yet.`,
            isApex
                ? `Add the A and AAAA records shown above for ${domain} (a root domain cannot use a CNAME).`
                : `Add a CNAME record named "${splitDomain(domain).host}" pointing to ${expect.cnameTarget}.`);
    }

    if (cname.length && !cnameOk && !landsHere) {
        add('cname_wrong_target',
            `The CNAME for ${domain} points to ${cname[0]}, not to ${expect.cnameTarget}.`,
            `Edit that CNAME so its value is exactly ${expect.cnameTarget}.`);
    }
    if (isApex && cname.length && !pointsHere) {
        add('apex_cname', `${domain} is a root domain with a CNAME, which most providers do not serve reliably.`,
            'Use the A and AAAA records instead, or your provider\'s ALIAS/ANAME record.');
    }
    const strangers4 = a.filter((ip) => !want4.has(normalize(ip)));
    const strangers6 = aaaa.filter((ip) => !want6.has(normalize(ip)));
    if ((strangers4.length || strangers6.length) && !cnameOk) {
        const proxied = [...strangers4, ...strangers6].some(isCloudflareAddress);
        if (proxied) {
            add('cloudflare_proxied',
                `${domain} answers with Cloudflare proxy addresses, so the real target is hidden.`,
                'In Cloudflare DNS, click the orange cloud next to this record so it turns grey ("DNS only"), then check again.');
        } else if (!pointsHere) {
            add('a_wrong_address',
                `${domain} points to ${[...strangers4, ...strangers6][0]}, which is not VibeBuild.`,
                'Replace the A/AAAA records on this name with the values above (remove old or parked-page records).');
        }
    }
    if (pointsHere && (strangers4.length || strangers6.length)) {
        add('mixed_records',
            `${domain} also has records that point somewhere else (${[...strangers4, ...strangers6][0]}), so some visitors will not reach your app.`,
            'Delete the extra A/AAAA records so only the VibeBuild values remain.');
    }
    if (ownershipTxt && !pointsHere) {
        add('only_txt',
            'The ownership TXT record is there, but the name does not point at VibeBuild yet, so no certificate can be issued.',
            isApex ? 'Add the A and AAAA records shown above.' : `Add the CNAME for ${domain} to ${expect.cnameTarget}.`);
    }
    if (transient && !pointsHere) {
        add('dns_unreachable', 'We could not reach the DNS servers for this name just now.', 'Nothing is wrong on your side necessarily. Check again in a minute.');
    }

    return { domain, isApex, records: { cname, a, aaaa }, pointsHere, via, ownershipTxt, registered, transient, problems };
}

/** The most actionable problem, or null. Order is the order problems are pushed (cause before symptom). */
export const primaryProblem = (inspection) => inspection.problems.find((p) => p.code !== 'mixed_records') || inspection.problems[0] || null;

// ─── Retry schedule ───────────────────────────────────────────────────

/** How long to wait before checking a not-yet-live domain again, by how long ago it was added. Fast at first, then patient. */
export function nextCheckDelayMs(ageMs) {
    const MIN = 60_000;
    if (ageMs < 15 * MIN) return MIN;
    if (ageMs < 2 * 60 * MIN) return 5 * MIN;
    if (ageMs < 24 * 60 * MIN) return 30 * MIN;
    return 6 * 60 * MIN;
}
