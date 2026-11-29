// Address rules shared by verify and find. No network here.
//  - normalizeEmail: the one cheap syntax check that runs before any paid call (a bad address never costs a verifier call).
//  - isGeneralBusinessAddress: find returns ONLY a published, role-style mailbox on the business's own domain. No personal names, and
//    nothing is ever guessed or constructed (we never turn "info" into "info@" + domain on our own): the address must be printed on
//    the business's own pages and its local part must be on the allowlist below.
import { createHmac } from 'node:crypto';
import { hkdfSync } from 'node:crypto';

const MAX_ADDRESS = 254;
const LOCAL = /^[a-z0-9!#$%&'*+/=?^_`{|}~.-]{1,64}$/;
const LABEL = /^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$/;

export function normalizeEmail(input) {
    if (typeof input !== 'string') return null;
    const s = input.trim().toLowerCase();
    if (!s || s.length > MAX_ADDRESS || /[\s,;<>()[\]\\":]/.test(s)) return null;
    const at = s.lastIndexOf('@');
    if (at < 1 || at !== s.indexOf('@')) return null;
    const local = s.slice(0, at); const domain = s.slice(at + 1);
    if (!LOCAL.test(local) || local.startsWith('.') || local.endsWith('.') || local.includes('..')) return null;
    const labels = domain.split('.');
    if (labels.length < 2 || !labels.every((l) => LABEL.test(l)) || !/^[a-z]{2,24}$/.test(labels[labels.length - 1])) return null;
    return s;
}

// Role-style mailboxes a business publishes for the public. Allowlist, not a pattern: anything else (a first name, an initial,
// "john.smith") is treated as personal and is never returned by find.
export const GENERAL_LOCAL_PARTS = Object.freeze(new Set([
    'info', 'contact', 'hello', 'hi', 'enquiries', 'enquiry', 'inquiries', 'inquiry', 'office', 'admin', 'mail', 'reception',
    'bookings', 'booking', 'reservations', 'sales', 'support', 'help', 'service', 'services', 'team', 'general', 'customerservice',
    'orders', 'shop', 'store', 'studio', 'clinic', 'front', 'frontdesk', 'welcome', 'membership', 'members', 'accounts',
]));
// Best first when several are published (the pilot found info@ and contact@ most often).
const PREFERENCE = ['info', 'contact', 'hello', 'enquiries', 'enquiry', 'inquiries', 'inquiry', 'office', 'reception', 'bookings', 'booking'];

export const isGeneralLocalPart = (local) => GENERAL_LOCAL_PARTS.has(String(local).toLowerCase());
export const generalRank = (local) => { const i = PREFERENCE.indexOf(local); return i < 0 ? PREFERENCE.length : i; };

export const siteHostOf = (host) => String(host || '').toLowerCase().replace(/\.$/, '').replace(/^www\./, '');

/** True when `address` is a general mailbox on the business's own domain (the site's host or a subdomain of it, www ignored). */
export function isGeneralBusinessAddress(address, siteHost) {
    const a = normalizeEmail(address);
    const h = siteHostOf(siteHost);
    if (!a || !h) return false;
    const [local, domain] = a.split('@');
    if (!isGeneralLocalPart(local)) return false;
    return domain === h || domain.endsWith(`.${h}`);
}

// Picks addresses out of page text. Deliberately plain: mailto: links and visible text, with HTML entities for "@" and "." decoded.
// Obfuscated spellings ("info [at] ...") are not decoded: a business that hides its address from scrapers is not asking to be found.
const decode = (t) => t.replace(/&#0*64;|&#x0*40;|&commat;/gi, '@').replace(/&#0*46;|&#x0*2e;|&period;/gi, '.').replace(/&amp;/gi, '&');
const EMAIL_IN_TEXT = /[a-z0-9._%+-]{1,64}@(?:[a-z0-9-]{1,63}\.)+[a-z]{2,24}/gi;
const FILE_LIKE = /\.(?:png|jpe?g|gif|webp|svg|css|js|ico|woff2?)$/i;

export function extractEmails(html) {
    if (typeof html !== 'string') return [];
    const text = decode(html.slice(0, 600_000));
    const out = new Set();
    for (const m of text.matchAll(/mailto:([^"'?\s<>]{3,254})/gi)) {
        let v = m[1]; try { v = decodeURIComponent(v); } catch { /* keep raw */ }
        const e = normalizeEmail(v);
        if (e && !FILE_LIKE.test(e)) out.add(e);
    }
    for (const m of text.matchAll(EMAIL_IN_TEXT)) {
        const e = normalizeEmail(m[0]);
        if (e && !FILE_LIKE.test(e)) out.add(e);
    }
    return [...out];
}

// ---- Hashing: the ledger and the suppression list never hold an address, only this keyed hash --------------------------------------
const PURPOSE = 'vibe-verify-address-v1';
/** Keyed hash of a normalised address. Platform-wide on purpose (a bounce in one app protects the others); not reversible without the key. */
export function hashAddress(masterKeyHex, address) {
    const a = normalizeEmail(address);
    if (!a) return null;
    if (typeof masterKeyHex !== 'string' || !/^[0-9a-f]{64}$/i.test(masterKeyHex)) throw new Error('master key must be 64 hex characters');
    const key = Buffer.from(hkdfSync('sha256', Buffer.from(masterKeyHex, 'hex'), Buffer.alloc(0), Buffer.from(PURPOSE), 32));
    return createHmac('sha256', key).update(a).digest('hex');
}
