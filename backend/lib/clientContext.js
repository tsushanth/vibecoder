// What a request tells us about where the person is, kept as coarse as possible:
//   - locale: the device or browser language tag (BCP-47, e.g. "pt-BR"), from the app's own field, else Accept-Language.
//   - country: a two-letter code from a header a trusted edge proxy sets (Cloudflare's CF-IPCountry and similar).
// The IP address is never read here, never logged and never stored. No precise location exists anywhere in this path.
//
// Both values are descriptive analytics only: nothing may use them for authorization, pricing or any other decision, because a
// client can send any locale, and a client that reaches the API without the edge proxy can send any country header.

const LANG = /^[a-z]{2,3}$/;
const SCRIPT = /^[A-Za-z]{4}$/;
const REGION = /^(?:[A-Za-z]{2}|\d{3})$/;
const MAX_RAW = 64;

/**
 * Normalises a language tag to canonical BCP-47 casing ("en-US", "zh-Hant-TW", "es-419"), or null when it is not a plain
 * language[-script][-region] tag. Underscores (Android's Locale.toString()) are accepted. Extensions and private use
 * ("-u-", "-x-"), "und" and "*" are refused: they carry nothing we would aggregate on.
 */
export function normalizeLocale(raw) {
    if (typeof raw !== 'string' || raw.length === 0 || raw.length > MAX_RAW) return null;
    const parts = raw.trim().replace(/_/g, '-').split('-');
    if (parts.length < 1 || parts.length > 3) return null;
    const lang = parts[0].toLowerCase();
    if (!LANG.test(lang) || lang === 'und') return null;
    const out = [lang];
    let rest = parts.slice(1);
    if (rest.length && SCRIPT.test(rest[0])) { out.push(rest[0][0].toUpperCase() + rest[0].slice(1).toLowerCase()); rest = rest.slice(1); }
    if (rest.length) {
        if (rest.length > 1 || !REGION.test(rest[0])) return null;
        out.push(rest[0].toUpperCase());
    }
    return out.join('-');
}

/** The best tag in an Accept-Language header (highest q, first on a tie), normalised, or null. */
export function localeFromAcceptLanguage(header) {
    if (typeof header !== 'string' || !header || header.length > 512) return null;
    let best = null;
    let bestQ = -1;
    for (const item of header.split(',').slice(0, 12)) {
        const [tag, ...params] = item.trim().split(';');
        if (!tag || tag === '*') continue;
        const q = params.map((p) => /^\s*q\s*=\s*([0-9.]+)\s*$/i.exec(p)).find(Boolean);
        const weight = q ? Number(q[1]) : 1;
        if (!Number.isFinite(weight) || weight <= 0) continue;
        const loc = normalizeLocale(tag);
        if (loc && weight > bestQ) { best = loc; bestQ = weight; }
    }
    return best;
}

/** The locale a request carries: body.locale (the apps' own field), the X-App-Locale header, then Accept-Language. */
export function localeFromRequest(req) {
    const body = req?.body && typeof req.body === 'object' ? req.body.locale : undefined;
    return normalizeLocale(body)
        || normalizeLocale(req?.headers?.['x-app-locale'])
        || localeFromAcceptLanguage(req?.headers?.['accept-language'])
        || null;
}

// Values edge networks use for "unknown", Tor, anonymous proxy and regions that are not countries.
const NOT_A_COUNTRY = new Set(['XX', 'T1', 'ZZ', 'A1', 'A2', 'O1', 'EU', 'AP', 'UN']);
const COUNTRY_HEADERS = ['cf-ipcountry', 'cloudfront-viewer-country', 'x-vercel-ip-country'];

/** A two-letter country code from an edge-proxy header, uppercase, or null. `env.COUNTRY_HEADER` names one more header to trust first. */
export function countryFromRequest(req, env = process.env) {
    const extra = typeof env?.COUNTRY_HEADER === 'string' ? env.COUNTRY_HEADER.trim().toLowerCase() : '';
    const names = /^[a-z0-9-]{1,40}$/.test(extra) ? [extra, ...COUNTRY_HEADERS] : COUNTRY_HEADERS;
    for (const name of names) {
        const v = req?.headers?.[name];
        const code = (Array.isArray(v) ? v[0] : v);
        if (typeof code !== 'string') continue;
        const up = code.trim().toUpperCase();
        if (/^[A-Z]{2}$/.test(up) && !NOT_A_COUNTRY.has(up)) return up;
    }
    return null;
}

/** { locale, country } for a request; either may be null. */
export function clientContext(req, env = process.env) {
    return { locale: localeFromRequest(req), country: countryFromRequest(req, env) };
}

/** The language part of a locale ("pt-BR" -> "pt"), or null. */
export const localeLanguage = (locale) => (typeof locale === 'string' && locale ? locale.split('-')[0] : null);
