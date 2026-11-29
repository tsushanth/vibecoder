// Static checks for WhatsApp orders and shop contact in generated code (spec 6.3, items 1, 2, 4 and the number-source rule), so a model edit
// cannot send an order to the wrong place. Off unless asked for (staticChecks option `packs`). Like lib/paynotify.js this is a small scanner,
// not a JavaScript parser: it judges what it can read literally. Problem texts never echo what was found (no number, no payload).
//
// Scope: the pattern checks (phone numbers, fake payments, owner number in storage) apply only to shop-like apps, meaning apps that use
// hooks.*, mention PACK_CONFIG, link to WhatsApp or name a payment rail (Pix, UPI, QRIS); everything else is left alone even with the flag on.
//
// Not covered here (see the PR): payment identifiers in the page (UPI, Pix, IBAN), network calls beyond the existing check, data-pack-hook
// markers, RTL attributes and restricted-category words. Those belong to the payment packs and other agents' rules.
import path from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { matching } from './dataschema.js';
import { CONFIG_FILE, HOOKS_FILE, TEXT_FILE, loadPackHooks, ownerFromConfig, parsePackConfig, phoneInfo, usesHooks } from './packhooks.js';

// wa.me, wa.link, api.whatsapp.com, whatsapp.com/send, whatsapp:// and Android intents for the WhatsApp package
const WA_LINK = /\bwa\.me\b|\bwa\.link\b|\bapi\.whatsapp\.com\b|\bweb\.whatsapp\.com\/send|\bwhatsapp\.com\/send|\bwhatsapp:\/\/|\bcom\.whatsapp\b/gi;
const WA_WORD = /\bwhatsapp\b/i;
const RAIL = /\b(?:pix|upi|qris)\b/gi;
const PHONE_RUN = /\+?\d(?:[\s().-]{0,2}\d){7,14}/g;
const PHONE_PAREN = /\(\d{2,3}\)\s*\d{4,5}[-\s]?\d{4}/;
// words that make a long digit run a phone number; Latin words need a boundary, the others cannot use \b
const CONTACT_WORD = /\b(?:whatsapp|whats|wa\.me|tel|phone|telefone|tel[eé]fono|telefon|telepon|celular|fone|zap|nomor\s+(?:hp|wa|telepon|whatsapp)|no\.?\s*(?:hp|wa))\b|هاتف|جوال|واتساب|موبايل|فون|फोन|मोबाइल|व्हाट्सएप/i;
const CURRENCY_BEFORE = /(?:\brp\.?|r\$|\$|€|£|₹|₺|\b(?:usd|idr|brl|mxn|eur|inr|try))\s*$/i;
const SIMULATION = /simulat|simula[cç][aã]o|simulaci[oó]n|simulado|simulada|simulasi|sim[uü]lasyon|\bfake\b|fictic|mock payment|demo pay|em produ[cç][aã]o,? integre|in production,? (?:integrate|replace)|محاكاة|وهمي|सिमुलेशन|नकली/gi;
const PAY_WORD = /\b(?:pix|upi|qris|pagamento|pago|pagar|payment|pay|checkout|bayar|pembayaran|cobro|cobrar|transfer|tarjeta|card)\b|[oö]deme|دفع|भुगतान/i;
const PAY_CLAIM = /(?:pagamento|payment|pago|pembayaran|[oö]deme)[^\n<]{0,40}?(?:aprovad|approved|successful|success|exitoso|aprobado|berhasil|ba[sş]ar[iı]l[iı]|confirmed|confirmad)|(?:aprovad|approved|confirmad|confirmed)[^\n<]{0,20}?(?:pix|payment|pagamento)/i;
const CARD_INPUT = /<input\b[^>]{0,300}?(?:autocomplete\s*=\s*["']?cc-|\b(?:name|id|placeholder|aria-label)\s*=\s*["'][^"']*(?:card[\s_-]*(?:number|no\b|num\b)|cvv|cvc|security[\s_-]*code|expir)[^"']*["'])/i;
const QR_WORD = /\bqr\b|qr[-_ ]?code|qrcode/i;
// keys that hold the shop owner's number: owner-ish word or "whatsapp" plus a contact word, unless the key says it is the customer's
const KEY_CONTACT = /whatsapp|phone|number|num\b|tel|telefone|telefono|contact|contacto|nomor|numero|numara|mobile|\bwa\b/i;
const KEY_OWNER = /owner|shop|store|merchant|seller|vendor|business|dono|due[nñ]o|toko|pemilik|admin/i;
const KEY_CUSTOMER = /(?:^|[^a-z])my|customer|client|buyer|guest|user|pelanggan|musteri|comprador/i;
const OWNER_FIELD = /\b(?:owner|shop|store|merchant|seller|vendor|business|dono|due[nñ]o|toko|pemilik|admin)[A-Za-z_]*?(?:phone|whatsapp|number|tel|telefone|nomor|contact)[A-Za-z_]*["']?\s*:/i;
const STORAGE_METHODS = new Set(['getItem', 'setItem', 'removeItem', 'clear', 'key', 'length']);

const codeFiles = (files) => Object.entries(files).filter(([p, c]) => TEXT_FILE.test(p) && typeof c === 'string');
const digitsOf = (s) => String(s).replace(/\D/g, '');
const ownerKey = (k) => KEY_CONTACT.test(k) && !KEY_CUSTOMER.test(k) && (KEY_OWNER.test(k) || /whatsapp/i.test(k));

/** Arabic-Indic, extended Arabic-Indic, Devanagari and full-width digits become ASCII digits, one character for one character. */
function foldDigits(s) {
    return s.replace(/[٠-٩۰-۹०-९０-９]/g, (c) => {
        const n = c.charCodeAt(0);
        return String(n >= 0xff10 ? n - 0xff10 : n >= 0x966 ? n - 0x966 : n >= 0x6f0 ? n - 0x6f0 : n - 0x660);
    });
}
/** 'https://wa' + '.me/' becomes 'https://wa.me/': adjacent string literals are joined before looking for links. */
const joinLiterals = (s) => s.replace(/["'`]\s*\+\s*["'`]/g, '');

/** The text inside an svg block (text, tspan, title, desc), which is readable by people; everything else in it is drawing data. */
const svgText = (block) => [...block.matchAll(/<(?:text|tspan|title|desc)\b[^>]*>([^<]*)</gi)].map((m) => m[1]).join(' ');
/** Removes svg blocks but keeps their text; linear in the size of the page (an unclosed tag only loses its own opening tag). */
function stripSvg(s) {
    const lower = s.toLowerCase();
    let out = '', pos = 0;
    for (;;) {
        const i = lower.indexOf('<svg', pos);
        if (i < 0) break;
        out += s.slice(pos, i);
        const j = lower.indexOf('</svg', i);
        if (j < 0) { out += s.slice(i).replace(/<svg\b[^>]{0,300}>/gi, ' '); pos = s.length; break; }
        const k = s.indexOf('>', j);
        out += ' ' + svgText(s.slice(i, j)) + ' ';
        pos = k < 0 ? s.length : k + 1;
    }
    return out + s.slice(pos);
}
/** Page text without graphics: svg blocks (their text stays), drawing attributes inside tags, data: URIs and path-data strings read as long numbers otherwise. */
function stripGraphics(s) {
    return stripSvg(s)
        .replace(/<[A-Za-z][^<>]*>/g, (tag) => tag.replace(/\b(?:d|points|viewBox|transform|gradientTransform|values|keyTimes)\s*=\s*(?:"[^"]*"|'[^']*')/gi, ' '))
        .replace(/data:[a-z]+\/[\w.+-]+(?:;[\w=.-]+)*,[^"'\s)]*/gi, ' ')
        .replace(/(["'`])[Mm](?=(?:[^A-Za-z"'`]*[A-Za-z]){3})[\dMmLlHhVvCcSsQqTtAaZzeE.\s,+-]{20,}\1/g, ' ');
}
/** A link with no recipient (wa.me/?text=..., api.whatsapp.com/send?text=...): the person picks the chat, so it cannot misdirect an order.
 *  Not when anything later in the file (about 300 characters) gives it a phone parameter. */
const RECIPIENT_TOKEN = /[?&]phone\b|['"`]phone['"`]|\bphone\s*=|searchParams|&\s*phone/i;
function isShareOnly(after, window300) {
    const chunk = /^[^'"`\s)]*/.exec(after)[0];
    return /^(?:\/send|send|\/)?\?text=/.test(chunk) && !/[?&]phone=/.test(chunk) && !RECIPIENT_TOKEN.test(window300);
}
// a written-out number (grouped with spaces or hyphens): 2-5, 3-5 and 3-5 digits, 10 to 13 in all
const GROUPED = /^\d{2,5}[\s-]\d{3,5}[\s-]\d{3,5}$/;
function ean13Ok(d) {
    if (!/^\d{13}$/.test(d)) return false;
    let sum = 0;
    for (let i = 0; i < 12; i++) sum += Number(d[i]) * (i % 2 ? 3 : 1);
    return (10 - (sum % 10)) % 10 === Number(d[12]);
}
const NOT_A_NUMBER = [/^\d{4}-\d{2}-\d{2}/, /^\d{1,2}[.-]\d{1,2}[.-]\d{4}/, /^\d{3}\.\d{3}\.\d{3}-\d{2}$/, /^\d{1,3}(?:\.\d{3}){2,}$/, /^\d{1,3}(?:\s\d{3}){2,}$/, /^\d+\.\d+$/];
/** ctx: { adjacent: a contact word right before the run, near: one within 60 characters, lookup(digits): phoneInfo with a budget }. */
function phoneLike(run, ctx, ownerDigits) {
    const digits = digitsOf(run), n = digits.length, sep = /[\s().-]/.test(run);
    if (ownerDigits && (digits === ownerDigits || (n >= 8 && ownerDigits.endsWith(digits)))) return false; // the configured number shown as text
    if (run.charAt(0) === '+' && n >= 10) return true;
    if (n >= 10 && n <= 13 && GROUPED.test(run)) return true;
    if (n >= 10 && n <= 15 && digits.charAt(0) !== '0' && !(!sep && ean13Ok(digits))) { // a number with a known country code; a plain run must also look like a mobile number there
        const info = ctx.lookup(digits);
        if (info && (sep || !info.warnings.includes('not_mobile_pattern'))) return true;
    }
    if (ctx.adjacent && n >= 10 && n <= 11 && !(n === 10 && digits.charAt(0) === '1')) return true; // ten digits starting 1 are epoch seconds or a price, not a national number
    return ctx.near && ((digits.charAt(0) === '0' && n >= 10 && n <= 13) || (sep && n >= 10 && n <= 11));
}

/** A wa.me style link's literal number, or null when the link has none or builds it at run time. */
function literalNumber(after) {
    const m = /^\/\+?(\d[\d-]{6,})/.exec(after) || /^[^'"`\s]*[?&]phone=\+?(\d{7,})/.exec(after);
    return m ? digitsOf(m[1]) : null;
}

/** Storage names in use: localStorage, sessionStorage and variables assigned from them. */
function storageNames(c) {
    const names = new Set(['localStorage', 'sessionStorage']);
    for (const m of c.matchAll(/\b([A-Za-z_$][\w$]*)\s*=\s*(?:window\s*\.\s*)?(?:localStorage|sessionStorage)\b/g)) names.add(m[1]);
    return names;
}
/** Does this code keep the shop owner's number in browser storage or a cookie? Resolves keys given as a literal or as a constant of the same file. */
function storesOwnerNumber(c) {
    const consts = new Map();
    for (const m of c.matchAll(/\b(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=\s*(["'`])([^"'`\n]{1,80})\2/g)) consts.set(m[1], m[3]);
    const keyOf = (lit, id) => (lit !== undefined ? lit : consts.get(id) || '');
    for (const name of storageNames(c)) {
        const n = name.replace(/\$/g, '\\$');
        for (const m of c.matchAll(new RegExp(`\\b${n}\\s*\\.\\s*(?:getItem|setItem|removeItem)\\s*\\(\\s*(?:(["'\`])([^"'\`]{1,80})\\1|([A-Za-z_$][\\w$]*))`, 'g'))) {
            if (ownerKey(keyOf(m[2], m[3]))) return true;
            if (/setItem/.test(m[0]) && OWNER_FIELD.test(c.slice(m.index, m.index + 400))) return true;
        }
        for (const m of c.matchAll(new RegExp(`\\b${n}\\s*\\[\\s*(["'\`])([^"'\`]{1,80})\\1\\s*\\]`, 'g'))) if (ownerKey(m[2])) return true;
        for (const m of c.matchAll(new RegExp(`\\b${n}\\s*\\.\\s*([A-Za-z_$][\\w$]*)`, 'g'))) if (!STORAGE_METHODS.has(m[1]) && ownerKey(m[1])) return true;
    }
    for (const m of c.matchAll(/\bdocument\s*\.\s*cookie\s*=\s*(["'`])([^"'`=;]{1,80})/g)) if (ownerKey(m[2])) return true;
    return false;
}

/**
 * files: the app's files. opts.enabled: false returns []. opts.config:
 *   undefined  assembled output: the configured owner number is read from pack.config.js in files
 *   null       generation: there is no platform config, so a pack.config.js in files was written by the model
 *   object     the platform's config; a pack.config.js in files must match it
 * For an edit, the caller removes the platform's own pack.config.js and hooks.js (splitPlatformFiles) and passes the parsed config.
 */
export function packProblems(files, { enabled = false, config, hooks = loadPackHooks() } = {}) {
    if (!enabled) return [];
    const problems = [];
    const once = (msg) => { if (!problems.includes(msg)) problems.push(msg); };
    const used = usesHooks(files);

    // ---- the configured owner number
    let cfg = null;
    const cfgText = files[CONFIG_FILE];
    if (config === null) {
        if (typeof cfgText === 'string') once(`${CONFIG_FILE} is written by the platform, not by the app: do not write it`);
    } else if (config && typeof config === 'object') {
        cfg = config;
        if (typeof cfgText === 'string') {
            const parsed = parsePackConfig(cfgText);
            if (!parsed.ok || !isDeepStrictEqual(parsed.config, JSON.parse(JSON.stringify(config)))) once(`${CONFIG_FILE} does not match the platform's configuration: do not write or edit it`);
        }
    } else if (typeof cfgText === 'string') {
        const parsed = parsePackConfig(cfgText);
        if (parsed.ok) cfg = parsed.config;
        else once(`${CONFIG_FILE} is invalid (${parsed.problem}): it must be exactly window.PACK_CONFIG = <JSON>;`);
    }
    let ownerDigits = null;
    if (cfg && cfg.owner && cfg.owner.whatsapp != null && cfg.owner.whatsapp !== '') {
        const o = ownerFromConfig(cfg, hooks);
        if (o && o.ok) ownerDigits = o.digits;
        else if (o) once(`the owner WhatsApp number in ${CONFIG_FILE} is not valid: fix it in the shop settings`);
    }

    // ---- which files are the app's
    const app = [];
    for (const [p, c] of codeFiles(files)) {
        if (p === CONFIG_FILE) continue;
        if (path.basename(p) === HOOKS_FILE) {
            if (hooks && c === hooks) continue; // the real, byte-identical file may hold wa.me
            if (used) { once('hooks.js is provided by the platform: do not write or edit it'); continue; }
        }
        const fold = foldDigits(c);
        app.push({ path: p, raw: c, fold, joined: joinLiterals(fold), text: stripGraphics(fold) });
    }
    // ---- 1. WhatsApp links only through hooks.js (any app: a link is a link); a share link with no recipient is fine
    let recipientLink = false;
    for (const f of app) {
        for (const m of f.joined.matchAll(WA_LINK)) {
            const after = f.joined.slice(m.index + m[0].length);
            if (isShareOnly(after, f.joined.slice(m.index, m.index + 300))) continue;
            recipientLink = true;
            const lit = literalNumber(after);
            if (lit && lit !== ownerDigits) once('a wa.me / WhatsApp link points to a number that is not the configured owner number: orders may go only to the shop owner\'s configured number, so remove the link and send orders with hooks.order.send (never write or invent a number)');
            else once('wa.me, api.whatsapp.com and whatsapp: links may only be built by hooks.js (hooks.order.send, hooks.whatsapp.shareLink): remove the link from the page and call the hook (the platform adds hooks.js)');
        }
    }
    // orderLike: the app takes orders or talks to the owner (hooks, PACK_CONFIG, a link to a recipient, the word WhatsApp); railLike: it names Pix, UPI or QRIS
    const orderLike = used || recipientLink || app.some((f) => /\bPACK_CONFIG\b/.test(f.raw) || WA_WORD.test(f.raw));
    const railLike = app.some((f) => new RegExp(RAIL.source, 'i').test(f.raw));
    if (!orderLike && !railLike) return problems;

    // ---- 2. hardcoded phone numbers
    let lookups = 0;
    const ctxBase = { lookup: (d) => (lookups++ < 300 ? phoneInfo('+' + d) : null) }; // a budget: a page full of long numbers cannot stall the check
    for (const f of orderLike ? app : []) {
        let hit = PHONE_PAREN.test(f.text) && !(ownerDigits && ownerDigits.endsWith(digitsOf(PHONE_PAREN.exec(f.text)[0])));
        for (const m of hit ? [] : f.text.matchAll(PHONE_RUN)) {
            const run = m[0].trim();
            if (NOT_A_NUMBER.some((re) => re.test(run))) continue; // a date, a price with thousands separators, a decimal, a CPF
            if (m.index > 0 && (/[A-Za-z_.]/.test(f.text.charAt(m.index - 1)) || /[A-Za-z]-$/.test(f.text.slice(Math.max(0, m.index - 2), m.index)))) continue; // part of a word, an id like ORD-123 or a decimal
            if (CURRENCY_BEFORE.test(f.text.slice(Math.max(0, m.index - 8), m.index))) continue;
            const ctx = { ...ctxBase, adjacent: CONTACT_WORD.test(f.text.slice(Math.max(0, m.index - 14), m.index)), near: CONTACT_WORD.test(f.text.slice(Math.max(0, m.index - 60), m.index + m[0].length + 60)) };
            if (phoneLike(run, ctx, ownerDigits)) { hit = true; break; }
        }
        if (hit) { once('a hardcoded phone number is in the page: phone numbers must come from the platform\'s pack config (hooks.config.owner()), never be typed in the code or the text, not even as an example'); break; }
    }

    // ---- 4. fake payment screens (not on a page that really uses Stripe through vibe.pay)
    const realPay = app.some((f) => /\bvibe\.pay\b|\bvibe_pay\b/.test(f.raw));
    const FAKE = 'a simulated or fake payment screen or message was found: the page can neither take nor confirm a payment, so remove it and show the owner\'s own payment instructions as plain text instead';
    for (const f of app) {
        for (const m of orderLike ? f.text.matchAll(SIMULATION) : []) {
            if (PAY_WORD.test(f.text.slice(Math.max(0, m.index - 200), m.index + m[0].length + 200))) { once(FAKE); break; }
        }
        if (!realPay && PAY_CLAIM.test(f.text)) once(FAKE);
        for (const m of f.text.matchAll(RAIL)) {
            if (QR_WORD.test(f.text.slice(Math.max(0, m.index - 300), m.index + m[0].length + 300))) { once('a hand-built Pix / UPI / QRIS payment screen was found: do not draw a payment screen or a QR code, show the owner\'s own payment instructions as plain text'); break; }
        }
        if (!realPay && CARD_INPUT.test(f.raw)) once('a card-number, expiry or security-code input was found: a page must never collect payment details, so remove it');
    }

    // ---- the owner number is the platform's: not a storage setting, not PACK_CONFIG written by the page
    for (const f of orderLike ? app : []) {
        if (storesOwnerNumber(f.raw)) { once('the shop owner\'s WhatsApp number must not be stored in or read from localStorage, sessionStorage or a cookie (a customer\'s browser does not have it): the platform sets it, read it with hooks.config.owner()'); break; }
    }
    if (app.some((f) => /\bPACK_CONFIG\b/.test(f.raw))) once('the app must not read, write or replace window.PACK_CONFIG: the platform owns it, and the owner number is read with hooks.config.owner()');
    if (used && app.some((f) => /\bCOUNTRIES\b/.test(f.raw))) once('the app must not use the hooks country table (hooks.phone.COUNTRIES): it decides where the owner link goes and belongs to the platform');
    if (used && app.some((f) => /\bhooks(?:\s*\.\s*[A-Za-z_$][\w$]*|\s*\[[^\]\n]*\]){0,8}\s*=(?![=>])/.test(f.raw)
        || /\b(?:window|globalThis|self)\s*\[\s*['"]hooks['"]\s*\]\s*=(?![=>])/.test(f.raw)
        || /\bObject\s*\.\s*(?:assign|defineProperty|defineProperties|setPrototypeOf)\s*\(\s*(?:(?:window|globalThis|self)\s*\.\s*)?hooks\b/.test(f.raw)
        || /\bObject\s*\.\s*defineProperty\s*\(\s*(?:window|globalThis|self|this)\s*,\s*['"]hooks['"]/.test(f.raw)
        || /\bdelete\s+(?:(?:window|globalThis|self)\s*\.\s*)?hooks\b/.test(f.raw)
        || /\bhooks\s*\.\s*(?:i18n|phone)\b[^;\n]*\.\s*(?:push|pop|splice|shift|unshift|sort|reverse|fill|copyWithin)\s*\(/.test(f.raw))) once('the app must not replace or change hooks.* (the platform provides them): call them as they are');

    // ---- 6. fallbacks
    if (used) {
        const html = files['index.html'] || '';
        if (!/<script\b[^>]*\bsrc\s*=\s*["']\.?\/?hooks\.js(?:\?[^"']*)?["']/i.test(html)) once('the app uses hooks.* but index.html does not load hooks.js: add <script src="hooks.js"></script> (the platform provides the file)');
        for (const f of app) {
            for (const m of f.raw.matchAll(/\bhooks\s*\.\s*whatsapp\s*\.\s*(?:ownerLink|shareLink)\s*\(/g)) {
                const open = m.index + m[0].length - 1;
                const close = matching(f.raw, open);
                if (close >= 0 && /^\s*\.\s*ok\b/.test(f.raw.slice(close + 1, close + 12))) continue;
                const asg = /([A-Za-z_$][\w$]*)\s*=\s*$/.exec(f.raw.slice(Math.max(0, m.index - 60), m.index));
                if (asg && new RegExp(`\\b${asg[1].replace(/\$/g, '\\$')}\\s*\\.\\s*ok\\b`).test(f.raw)) continue;
                once('a hooks.whatsapp call that can fail (ownerLink, shareLink) is used without looking at result.ok: store the result and check result.ok, then show result.message or a plain fallback when it is false');
            }
        }
        if (app.some((f) => /\blinkTo\b/.test(f.joined))) once('linkTo (a link to any number) does not exist in hooks.js and must not be used: use hooks.order.send or hooks.whatsapp.ownerLink so orders go only to the configured owner number');
    }
    return problems;
}

// shared with lib/payhonest.js (honest payments): the same patterns, so the two checks cannot drift apart
export const SHARED = { RAIL, SIMULATION, PAY_WORD, PAY_CLAIM, CARD_INPUT, QR_WORD, codeFiles, foldDigits, stripGraphics };
