// Which part of a domain name is the registrable ("root") domain, and which part is a subdomain label.
//
// This file is kept byte-for-byte identical in backend/services/ and web/src/lib/ (a backend test fails if they drift), so the
// server and the web fallback give the same answer. It is plain ES module code with no imports.
//
// Approach: a hand-maintained table of the multi-label public suffixes (co.uk, com.au, ...) taken from the ICANN section of
// the Public Suffix List, grouped by country ending. It is a subset, not the whole list. Limits:
//   - Endings that are not in the table are treated as ordinary one-label endings, so an unlisted multi-label suffix would
//     be shown as a subdomain. Verification accepts either record type, so this only changes the wording, never the outcome.
//   - Wildcard and exception rules of the full list are not modelled.
//   - Private-section entries (hosting platforms) are not included, except the few registry-style ones listed below.
// To add an ending, add its second label to the right country row.

const SECOND_LEVEL = {
    uk: 'co org me ac gov ltd plc net',
    au: 'com net org edu gov asn id',
    nz: 'co net org ac govt geek gen kiwi maori school health cri iwi',
    za: 'co org net gov ac edu web law mil ngo nom school tm',
    br: 'com net org edu gov mil art eco emp eng tv blog adv bio jus med',
    mx: 'com net org edu gob',
    ar: 'com net org edu gob gov int mil tur',
    ru: 'com net org pp ac edu gov int mil',
    es: 'com org nom gob edu',
    in: 'co net org firm gen ind ac edu res gov nic mil',
    jp: 'co ne or ac ad ed go gr lg',
    tr: 'com net org edu gov gen biz info name web k12 av bbs bel dr kep mil pol tel tv',
    cn: 'com net org edu gov ac mil',
    kr: 'co ne or go ac re pe mil',
    tw: 'com net org edu gov idv',
    hk: 'com net org edu gov idv',
    sg: 'com net org edu gov per',
    my: 'com net org edu gov',
    ph: 'com net org edu gov',
    vn: 'com net org edu gov',
    id: 'co or ac go web my sch',
    th: 'co or ac go in net',
    pk: 'com net org edu gov',
    bd: 'com net org edu gov',
    lk: 'com org edu gov',
    il: 'co org ac gov net',
    sa: 'com net org edu gov',
    ae: 'co net org ac gov',
    qa: 'com net org edu gov',
    kw: 'com net org edu gov',
    jo: 'com net org edu gov',
    lb: 'com net org edu gov',
    eg: 'com net org edu gov',
    ng: 'com net org edu gov',
    ke: 'co or ac go ne',
    gh: 'com org edu gov',
    tz: 'co or ac go ne',
    ug: 'co or ac go ne',
    zm: 'co org ac gov',
    zw: 'co org ac gov',
    ma: 'co net org ac gov',
    tn: 'com org net',
    co: 'com net org edu gov',
    pe: 'com net org edu gob',
    ve: 'com net org co',
    ec: 'com net org edu gob',
    uy: 'com net org edu gub',
    py: 'com net org edu gov',
    bo: 'com net org edu gob',
    gt: 'com net org edu gob',
    do: 'com net org edu gob',
    pa: 'com net org edu gob',
    sv: 'com org edu gob',
    ni: 'com net org edu gob',
    hn: 'com net org edu gob',
    cr: 'co or ac go',
    cu: 'com net org edu',
    ua: 'com net org edu gov in',
    pl: 'com net org edu gov info biz',
    pt: 'com org edu gov',
    at: 'co or ac gv',
    gr: 'com net org edu gov',
    hu: 'co org info',
    ro: 'com org',
    hr: 'com',
    rs: 'co org in',
    cy: 'com net org',
    mt: 'com net org edu gov',
    ee: 'com pri',
    kz: 'com org edu gov',
    by: 'com',
    az: 'com net org edu gov',
    ge: 'com org edu gov',
    // Registry-style names under a country or generic ending that people do register under.
    de: 'com',
};

const MULTI_LABEL_SUFFIXES = new Set(
    Object.entries(SECOND_LEVEL).flatMap(([tld, seconds]) => seconds.split(' ').map((s) => `${s}.${tld}`)),
);

/** Number of trailing labels that form the public suffix of this name (1 for .com, 2 for .co.uk). */
function suffixLength(labels) {
    if (labels.length >= 2 && MULTI_LABEL_SUFFIXES.has(labels.slice(-2).join('.'))) return 2;
    return 1;
}

/** @param {string} name  @returns {boolean} true when the name is itself a multi-label public suffix we know (co.uk) */
export function isKnownMultiLabelSuffix(name) {
    return MULTI_LABEL_SUFFIXES.has(String(name || '').toLowerCase().replace(/\.$/, ''));
}

/**
 * Split a domain into its registrable (root) domain and the subdomain part.
 *   splitDomain('app.dev.example.co.uk') -> { apex: 'example.co.uk', isApex: false, host: 'app.dev', suffix: 'co.uk' }
 *   splitDomain('example.com')           -> { apex: 'example.com', isApex: true, host: '@', suffix: 'com' }
 * `host` is everything left of the root domain (what most DNS providers want in the "Name" field), or '@' for the root itself.
 * @param {string} domain
 * @returns {{ apex: string, isApex: boolean, host: string, suffix: string }}
 */
export function splitDomain(domain) {
    const labels = String(domain || '').toLowerCase().replace(/\.$/, '').split('.').filter(Boolean);
    const suffixLen = suffixLength(labels);
    const keep = suffixLen + 1; // the root domain is one label plus the suffix
    const isApex = labels.length <= keep;
    return {
        apex: labels.slice(-keep).join('.'),
        isApex,
        host: isApex ? '@' : labels.slice(0, labels.length - keep).join('.'),
        suffix: labels.slice(-suffixLen).join('.'),
    };
}

/**
 * Record guidance shared by the server guide and the web fallback: a root domain takes A/AAAA records (a CNAME is not allowed
 * there); anything below it takes one CNAME.
 * @param {string} domain
 * @returns {{ kind: 'root' | 'subdomain', host: string, apex: string }}
 */
export function recordKind(domain) {
    const { isApex, host, apex } = splitDomain(domain);
    return { kind: isApex ? 'root' : 'subdomain', host, apex };
}
