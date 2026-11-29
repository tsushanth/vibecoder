// What a request tells us about where the person is, kept as coarse as possible:
//   - locale: the device or browser language tag (BCP-47, e.g. "pt-BR"), from the app's own field, else Accept-Language.
//   - country: a two-letter code from ONE header, named by COUNTRY_HEADER, that our own edge proxy sets, and only when the request
//     also carries the proxy's shared secret (X-Edge-Auth = EDGE_AUTH_SECRET). Without both settings, country is never stored.
// The IP address is never read here, never logged and never stored. No precise location exists anywhere in this path.
//
// Both values are descriptive analytics only: nothing may use them for authorization, pricing or any other decision, because a
// client can send any locale. Country is the one value a client could forge for itself, which is why it is trusted only behind
// the shared secret: the API's own address stays reachable without the proxy, and a bare CF-IPCountry header proves nothing.

import { createHash, timingSafeEqual } from 'node:crypto';

const LANG = /^[a-z]{2,3}$/;
const SCRIPT = /^[A-Za-z]{4}$/;
const REGION = /^(?:[A-Za-z]{2}|\d{3})$/;
const VARIANT = /^(?:[A-Za-z0-9]{5,8}|\d[A-Za-z0-9]{3})$/;
const SINGLETON = /^[A-Za-z0-9]$/;
const SUBTAG = /^[A-Za-z0-9]{1,8}$/;
const MAX_RAW = 64;
const EXTLANG = /^[A-Za-z]{3}$/;
// Java and Android still report the pre-1989 ISO 639 codes (Locale.toString() gives in_ID, iw_IL); the current codes are what the
// rest of the data (prompt_lang, the app's own language list) uses, so Indonesian and Hebrew would otherwise split in two.
const LEGACY_LANGUAGE = Object.freeze({ in: 'id', iw: 'he', ji: 'yi', jw: 'jv' });

/**
 * Normalises a language tag to language[-script][-region] in canonical casing ("en-US", "zh-Hant-TW", "es-419"), or null when it
 * is not a well-formed tag. Underscores (Android's Locale.toString()) are accepted, legacy codes are mapped (in -> id, iw -> he, ji -> yi, jw -> jv) and an extended-language subtag is dropped. Variants ("-valencia", "-1996"), Unicode
 * extensions ("-u-nu-latn", "-u-fw-mon") and private use ("-x-...") are dropped, not refused: phones send them for number and
 * calendar preferences, and the language and region are what we aggregate on. "und" and "*" are refused.
 */
export function normalizeLocale(raw) {
    if (typeof raw !== 'string' || raw.length === 0 || raw.length > MAX_RAW) return null;
    const parts = raw.trim().replace(/_/g, '-').split('-');
    if (parts.length > 12) return null;
    const first = parts[0].toLowerCase();
    if (!LANG.test(first) || first === 'und') return null;
    const lang = LEGACY_LANGUAGE[first] || first;
    const out = [lang];
    let i = 1;
    // An extended-language subtag (zh-yue-HK, zh-cmn-Hans-CN) is dropped: the primary language is what we aggregate on.
    if (first.length === 2 && i < parts.length && EXTLANG.test(parts[i])) i++;
    if (i < parts.length && SCRIPT.test(parts[i])) { out.push(parts[i][0].toUpperCase() + parts[i].slice(1).toLowerCase()); i++; }
    if (i < parts.length && REGION.test(parts[i])) { out.push(parts[i].toUpperCase()); i++; }
    while (i < parts.length) {
        const p = parts[i];
        if (VARIANT.test(p)) { i++; continue; }
        if (SINGLETON.test(p)) { // an extension or private use: everything after it must be well formed, and is dropped
            const rest = parts.slice(i + 1);
            if (rest.length === 0 || !rest.every((q) => SUBTAG.test(q))) return null; // a singleton with nothing after it is malformed
            break;
        }
        return null;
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

/** The device locale a request carries: body.locale (the apps' own field), the X-App-Locale header, then Accept-Language. */
export function localeFromRequest(req) {
    const body = req?.body && typeof req.body === 'object' ? req.body.locale : undefined;
    return normalizeLocale(body)
        || normalizeLocale(req?.headers?.['x-app-locale'])
        || localeFromAcceptLanguage(req?.headers?.['accept-language'])
        || null;
}

/** The language the app is showing (body.uiLanguage or the X-App-Ui-Language header), normalised like a locale, or null. */
export function uiLanguageFromRequest(req) {
    const body = req?.body && typeof req.body === 'object' ? req.body.uiLanguage : undefined;
    return normalizeLocale(body) || normalizeLocale(req?.headers?.['x-app-ui-language']) || null;
}

// ISO 3166-1 alpha-2, officially assigned codes (249). Anything else is not a country: "QQ", "XX", Tor ("T1"), regions ("EU").
export const ISO_COUNTRIES = new Set(('AD AE AF AG AI AL AM AO AQ AR AS AT AU AW AX AZ BA BB BD BE BF BG BH BI BJ BL BM BN BO BQ BR BS BT BV BW BY BZ '
    + 'CA CC CD CF CG CH CI CK CL CM CN CO CR CU CV CW CX CY CZ DE DJ DK DM DO DZ EC EE EG EH ER ES ET FI FJ FK FM FO FR '
    + 'GA GB GD GE GF GG GH GI GL GM GN GP GQ GR GS GT GU GW GY HK HM HN HR HT HU ID IE IL IM IN IO IQ IR IS IT JE JM JO JP '
    + 'KE KG KH KI KM KN KP KR KW KY KZ LA LB LC LI LK LR LS LT LU LV LY MA MC MD ME MF MG MH MK ML MM MN MO MP MQ MR MS MT MU MV MW MX MY MZ '
    + 'NA NC NE NF NG NI NL NO NP NR NU NZ OM PA PE PF PG PH PK PL PM PN PR PS PT PW PY QA RE RO RS RU RW '
    + 'SA SB SC SD SE SG SH SI SJ SK SL SM SN SO SR SS ST SV SX SY SZ TC TD TF TG TH TJ TK TL TM TN TO TR TT TV TW TZ '
    + 'UA UG UM US UY UZ VA VC VE VG VI VN VU WF WS YE YT ZA ZM ZW').split(' '));

export const EDGE_AUTH_HEADER = 'x-edge-auth';
const MIN_EDGE_SECRET = 16;
const digest = (v) => createHash('sha256').update(String(v)).digest();

/**
 * A two-letter country code, or null. Trusted only when ALL of these hold:
 *   - env.COUNTRY_HEADER names the one header our edge proxy fills with the country (there is no default list: a request header
 *     such as CF-IPCountry means nothing unless we know a proxy we control sets it);
 *   - env.EDGE_AUTH_SECRET is set (16+ characters) and the request carries it in X-Edge-Auth, compared in constant time, so a client
 *     that reaches the API directly (the fly.dev address stays reachable) cannot choose its own country;
 *   - the value is an assigned ISO 3166-1 alpha-2 code.
 * The request body is never read for a country.
 */
export function countryFromRequest(req, env = process.env) {
    const name = typeof env?.COUNTRY_HEADER === 'string' ? env.COUNTRY_HEADER.trim().toLowerCase() : '';
    const secret = env?.EDGE_AUTH_SECRET;
    if (!/^[a-z0-9-]{1,40}$/.test(name) || typeof secret !== 'string' || secret.length < MIN_EDGE_SECRET) return null;
    const presented = req?.headers?.[EDGE_AUTH_HEADER];
    if (typeof presented !== 'string' || !timingSafeEqual(digest(presented), digest(secret))) return null;
    const v = req?.headers?.[name];
    const code = Array.isArray(v) ? v[0] : v;
    if (typeof code !== 'string') return null;
    const up = code.trim().toUpperCase();
    return ISO_COUNTRIES.has(up) ? up : null;
}

/** { locale, country, uiLanguage } for a request; each may be null. */
export function clientContext(req, env = process.env) {
    return { locale: localeFromRequest(req), country: countryFromRequest(req, env), uiLanguage: uiLanguageFromRequest(req) };
}

/** The language part of a locale ("pt-BR" -> "pt"), or null. */
export const localeLanguage = (locale) => (typeof locale === 'string' && locale ? locale.split('-')[0] : null);
