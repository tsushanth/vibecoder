// Static checks for WhatsApp orders and shop contact in generated code (spec 6.3, items 1, 2, 4 and the number-source rule), so a model edit
// cannot send an order to the wrong place. Off unless asked for (staticChecks option `packs`). Like lib/paynotify.js this is a small scanner,
// not a JavaScript parser: it judges what it can read literally. Problem texts never echo what was found (no number, no payload).
//
// Not covered here (see the PR): payment identifiers in the page (UPI, Pix, IBAN), card inputs, network calls beyond the existing check,
// data-pack-hook markers, RTL attributes and restricted-category words. Those belong to the payment packs and other agents' rules.
import path from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { CONFIG_FILE, HOOKS_FILE, loadPackHooks, ownerFromConfig, parsePackConfig, usesHooks } from './packhooks.js';

const TEXT_FILE = /\.(html?|js|mjs)$/i;

// wa.me, api.whatsapp.com, web.whatsapp.com/send and whatsapp:// links
const WA_LINK = /\bwa\.me\b|\bapi\.whatsapp\.com\b|\bweb\.whatsapp\.com\/send|\bwhatsapp:\/\//gi;
const PHONE_RUN = /\+?\d(?:[\s().-]{0,2}\d){7,14}/g;
// words that make a long digit run a phone number; Latin words need a boundary, the others cannot use \b
const CONTACT_WORD = /\b(?:whatsapp|whats|wa\.me|wa|tel|phone|telefone|tel[eé]fono|telefon|telepon|celular|cel|fone|zap|mobile|call|contact|contato|contacto|owner|nomor|numara|numero|n[uú]mero|hp)\b|هاتف|جوال|واتساب|رقم|موبايل|فون|फोन|नंबर|मोबाइल|व्हाट्सएप/i;
const SIMULATION = /simulat|simula[cç][aã]o|simulaci[oó]n|simulado|simulada|simulasi|sim[uü]lasyon|\bfake\b|fictic|mock payment|demo pay|em produ[cç][aã]o,? integre|in production,? (?:integrate|replace)|محاكاة|وهمي|सिमुलेशन|नकली/gi;
const PAY_WORD = /\b(?:pix|upi|qris|pagamento|pago|pagar|payment|pay|checkout|bayar|pembayaran|cobro|cobrar|transfer|tarjeta|card)\b|[oö]deme|دفع|भुगतान/i;
const RAIL = /\b(?:pix|upi|qris)\b/gi;
const QR_WORD = /\bqr\b|qr[-_ ]?code|qrcode/i;
const LS_CALL = /\blocalStorage\s*(?:\.\s*(?:getItem|setItem|removeItem)\s*\(\s*(["'`])([^"'`]{1,80})\1|\[\s*(["'`])([^"'`]{1,80})\3\s*\]|\.\s*([A-Za-z_$][\w$]*))/g;
const OWNER_KEY = /whatsapp|\bwa[_ -]?num|(?:owner|shop|store|merchant|seller|vendor|business|dono|due[nñ]o|toko|pemilik)[\w .-]*?(?:phone|number|num|tel|telefone|telefono|contact|contacto|nomor|numero|numara|cel|mobile)/i;
const FALLIBLE = /\bhooks\.whatsapp\.(?:ownerLink|shareLink)\s*\(/;

const codeFiles = (files) => Object.entries(files).filter(([p, c]) => TEXT_FILE.test(p) && typeof c === 'string');
const digitsOf = (s) => String(s).replace(/\D/g, '');

/** A wa.me style link's literal number, or null when the link has none or builds it at run time. */
function literalNumber(after) {
    const m = /^\/\+?(\d[\d-]{6,})/.exec(after) || /^[^'"`\s]*[?&]phone=\+?(\d{7,})/.exec(after);
    return m ? digitsOf(m[1]) : null;
}

/**
 * files: the app's files. opts.enabled: false returns []. opts.config:
 *   undefined  assembled output: the configured owner number is read from pack.config.js in files
 *   null       generation: there is no platform config, so a pack.config.js in files was written by the model
 *   object     the platform's config; a pack.config.js in files must match it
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
        app.push([p, c]);
    }

    // ---- 1. WhatsApp links only through hooks.js
    for (const [, c] of app) {
        for (const m of c.matchAll(WA_LINK)) {
            const lit = literalNumber(c.slice(m.index + m[0].length));
            if (lit && lit !== ownerDigits) once('a wa.me / WhatsApp link points to a number that is not the configured owner number: orders may go only to the shop owner\'s configured number, so remove the link and send orders with hooks.order.send (never write or invent a number)');
            else once('wa.me, api.whatsapp.com and whatsapp: links may only be built by hooks.js (hooks.order.send, hooks.whatsapp.shareLink): remove the link from the page and call the hook (the platform adds hooks.js)');
        }
    }

    // ---- 2. hardcoded phone numbers
    for (const [, c] of app) {
        for (const m of c.matchAll(PHONE_RUN)) {
            const run = m[0].trim();
            if (/^\d{4}-\d{2}-\d{2}$/.test(run)) continue;
            const around = c.slice(Math.max(0, m.index - 60), m.index + m[0].length + 60);
            if (CONTACT_WORD.test(around)) { once('a hardcoded phone number is in the page: phone numbers must come from the platform\'s pack config (hooks.config.owner()), never be typed in the code or the text, not even as an example'); break; }
        }
    }

    // ---- 4. fake payment screens
    for (const [, c] of app) {
        for (const m of c.matchAll(SIMULATION)) {
            if (PAY_WORD.test(c.slice(Math.max(0, m.index - 200), m.index + m[0].length + 200))) { once('a simulated or fake payment screen or message was found: the page can neither take nor confirm a payment, so remove it and show the owner\'s own payment instructions as plain text instead'); break; }
        }
        for (const m of c.matchAll(RAIL)) {
            if (QR_WORD.test(c.slice(Math.max(0, m.index - 300), m.index + m[0].length + 300))) { once('a hand-built Pix / UPI / QRIS payment screen was found: do not draw a payment screen or a QR code, show the owner\'s own payment instructions as plain text'); break; }
        }
    }

    // ---- the owner number is not a localStorage setting
    for (const [, c] of app) {
        for (const m of c.matchAll(LS_CALL)) {
            if (OWNER_KEY.test(m[2] || m[4] || m[5] || '')) { once('the shop owner\'s WhatsApp number must not be stored in or read from localStorage (a customer\'s browser does not have it): the platform sets it, read it with hooks.config.owner()'); break; }
        }
    }

    // ---- 6. fallbacks
    if (used) {
        const html = files['index.html'] || '';
        if (!/<script\b[^>]*\bsrc\s*=\s*["']\.?\/?hooks\.js(?:\?[^"']*)?["']/i.test(html)) once('the app uses hooks.* but index.html does not load hooks.js: add <script src="hooks.js"></script> (the platform provides the file)');
        if (app.some(([, c]) => FALLIBLE.test(c)) && !app.some(([, c]) => /\.ok\b/.test(c))) once('a hooks.whatsapp call that can fail (ownerLink, shareLink) is used without looking at result.ok: check result.ok and show result.message, or a plain fallback, when it is false');
        if (app.some(([, c]) => /\bhooks\.whatsapp\.linkTo\b/.test(c))) once('hooks.whatsapp.linkTo takes any number and is for the setup form only: use hooks.order.send or hooks.whatsapp.ownerLink so orders go only to the configured owner number');
    }
    return problems;
}
