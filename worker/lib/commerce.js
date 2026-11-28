// Owner-contact orders (a shop that sends the order to its owner on WhatsApp, a booking that calls the owner): the order must reach
// the OWNER, the number must be an editable setting, and no made-up number may ship. Pilot 2026-11-28: in 5 of 5 shop apps the order
// went to the customer's own phone or to a placeholder number that belongs to a stranger.
// Advisories go to one fix pass (generate.js); repairPlaceholderPhones is the last resort on the final files, so an app never
// ships a number nobody typed.

const TEXT_FILE = /\.(html?|js|mjs)$/i;
const WA_LINK = /(?:wa\.me\/|(?:api|web)\.whatsapp\.com\/send\?(?:[^'"`\s]*&)?phone=|whatsapp:\/\/send\?(?:[^'"`\s]*&)?phone=)/gi;
const OWNER_WORD = /owner|shop|store|merchant|seller|vendor|business|admin|settings|config|sahip|magaza|mağaza|isletme|işletme|dono|lojista|loja|tienda|negocio|propietari|due[nñ]o|pemilik|toko|dukaan|malik|مالك|صاحب|متجر/i;
const CUSTOMER_WORD = /customer|client|buyer|guest|visitor|sender|user|comprador|cliente|m[uü][sş]teri|pelanggan|ग्राहक|عميل|زبون/i;
const OWNER_FIELD = /owner|shop|store|seller|merchant|sahip|dono|lojista|propietari|due[nñ]o|pemilik|malik|مالك/i;
const PHONE_WORD = /whats|phone|tel|n[uú]mero|numara|nomor|number|celular|mobile|contact|telefon|رقم|फोन|नंबर/i;
const PHONE_LINE = /phone|whats|wa\.me|\btel\b|tel:|sms:|n[uú]mero|numara|nomor|contact|owner|shop|celular|mobile|telefon|رقم|फोन|नंबर/i;
const NOT_IDENT = new Set(['replace', 'trim', 'value', 'getElementById', 'querySelector', 'encodeURIComponent', 'String', 'Number', 'parseInt', 'length', 'substring', 'slice', 'startsWith', 'document', 'window', 'const', 'let', 'var', 'text', 'return', 'if', 'else', 'D', 'g', 'getItem', 'localStorage', 'push', 'join', 'toString']);

/** Text of the app's page and scripts. */
const sources = (files) => Object.entries(files).filter(([p, c]) => TEXT_FILE.test(p) && typeof c === 'string' && !/(^|\/)vibe(data)?\.js$/.test(p));

/** Digits of any script (Arabic-Indic, Devanagari, Persian, full-width, ...) as ASCII. NFKC alone leaves Arabic-Indic and Devanagari digits. */
export function foldDigits(text) {
    return String(text ?? '').normalize('NFKC').replace(/\p{Nd}/gu, (ch) => {
        const cp = ch.codePointAt(0);
        let run = 0; // Unicode decimal digits come in blocks of ten: the place in the run is the value
        while (run < 60 && /^\p{Nd}$/u.test(String.fromCodePoint(cp - run - 1))) run++;
        return String(run % 10);
    });
}

const KEYPAD = { a: 2, b: 2, c: 2, d: 3, e: 3, f: 3, g: 4, h: 4, i: 4, j: 5, k: 5, l: 5, m: 6, n: 6, o: 6, p: 7, q: 7, r: 7, s: 7, t: 8, u: 8, v: 8, w: 9, x: 9, y: 9, z: 9 };
/** "1-800-FLOWERS" is the number 18003569377: letters after a dashed or bracketed digit group are keypad letters. */
const vanityToDigits = (text) => text.replace(/(\+?\d[\d\s().-]*?[-)])\s?([A-Za-z]{3,10}(?:-[A-Za-z]{2,6})?)\b/g, (m, head, letters) => head + letters.replace(/-/g, '').toLowerCase().replace(/[a-z]/g, (c) => KEYPAD[c]));

/** Every digit sequence of 7 or more that the creator typed in the request, with digits of any script folded to ASCII. */
export function promptNumbers(prompt) {
    const folded = vanityToDigits(foldDigits(prompt).replace(/\(\s*0\s*\)/g, '')); // "+44 (0)7123 ..." is written 447123 ... in the international form
    return (folded.match(/\+?\d[\d\s().-]{5,}\d/g) || []).map((m) => m.replace(/\D/g, '')).filter((d) => d.length >= 7);
}
const noZeros = (d) => d.replace(/^0+/, ''); // trunk zero (0300 ..., 07123 ...) and the 00 international prefix
/** One canonical form per number: no trunk/international zeros, and the mobile markers wa.me never needs (Mexico 52 1 ..., Argentina 54 9 ...). */
function canon(digits) {
    const d = noZeros(digits);
    if (/^521\d{10}$/.test(d)) return `52${d.slice(3)}`;
    if (/^549\d{10}$/.test(d)) return `54${d.slice(3)}`;
    return d;
}
/**
 * How a number in the app relates to the numbers the request gave: 'same' (one is the other, in local or international form),
 * 'maybe' (the last 7 digits agree but the rest does not: a different country code or a typo, so unsure) or 'no'.
 */
function relation(digits, known) {
    const d = canon(digits);
    let maybe = false;
    for (const raw of known) {
        const k = canon(raw);
        if (d.length >= 7 && k.length >= 7 && (k.endsWith(d) || d.endsWith(k) || k.includes(d))) return 'same';
        if (d.length >= 9 && k.length >= 9 && d.slice(-7) === k.slice(-7)) maybe = true;
    }
    return maybe ? 'maybe' : 'no';
}

// A quoted digit string is only a phone number when it is named like one. Dates, ISBNs, barcodes, SKUs and order numbers also have 8 to 15 digits.
const DATE_SHAPE = /^(?:\d{4}[-/. ]\d{1,2}[-/. ]\d{1,2}|\d{1,2}[-/. ]\d{1,2}[-/. ]\d{4})$/;
const ISBN_SHAPE = /^97[89][\d -]{9,}$/;
const NON_PHONE_KEY = /order|invoice|barcode|sku|isbn|gtin|serial|tracking|timestamp|account|iban|receipt|ticket|licen|version|price|amount|total|created|updated|\b(?:id|ean|upc|ref|date|time|code|zip|postal|card|pin)\b/i;
const PHONE_KEY = /phone|whats|\bwa\b|\btel\b|telefon|mobile|\bcell|celular|\bhp\b|\bsms\b|dial|\bcall\b|contact|helpline|hotline/i;
// a name that says "when", not "who": a number under it is a time stamp, even if it also says contact/phone ("contactedAt")
const TIME_KEY = /\b(?:at|time|date|stamp|timestamp|ts|epoch|created|updated|expires?|until|since|seen)\b|timestamp|epoch/i;
const EPOCH_SHAPE = /^(?:1[5-9]\d{11}|20\d{12})$/; // 13-digit epoch milliseconds, 14-digit YYYYMMDDHHMMSS
const NUMBER_KEY = /number|n[uú]mero|numara|nomor/i;
/** The name an assigned string literal is stored under (`shopPhone = '...'`, `{ whatsapp: '...' }`, `data-phone="..."`), or ''. */
function keyBefore(text, index) {
    const m = /([A-Za-z_$][\w$-]*)["'`]?\s*(?::|=|\|\|\s*)\s*(?:\(\s*)?$/.exec(text.slice(Math.max(0, index - 80), index));
    return m ? words(m[1]) : '';
}

function stripPlaceholders(text) {
    // an example format in a field hint ("+55 11 91234-5678") is not a number the app uses
    return text.replace(/\b(?:placeholder|title|aria-label|alt)\s*=\s*("[^"]*"|'[^']*')/gi, (m, v) => m.replace(v, `${v[0]}${' '.repeat(v.length - 2)}${v[0]}`));
}

/** Phone-like quoted literals and tel:/sms: numbers. Returns [{ file, index, raw, digits, kind }]. */
function literalNumbers(text, file, hasWa) {
    const out = [];
    const clean = stripPlaceholders(text);
    for (const m of clean.matchAll(/(["'`])(\+?\d[\d\s().-]{5,18}\d)\1/g)) {
        const digits = m[2].replace(/\D/g, '');
        if (digits.length < 8 || digits.length > 15) continue;
        if (!hasWa) continue;
        if (DATE_SHAPE.test(m[2].trim()) || ISBN_SHAPE.test(m[2].trim())) continue;
        if (EPOCH_SHAPE.test(digits) && !/\D/.test(m[2])) continue;
        const key = keyBefore(clean, m.index);
        if (TIME_KEY.test(key)) continue;
        const phoneKey = PHONE_KEY.test(key);
        // a phone-like word in the name wins over order/account/code words ("orderWhatsapp", "accountPhone"): the number is a phone number
        if (!phoneKey && NON_PHONE_KEY.test(key)) continue;
        // sure = named like a phone, or written with a leading + (a date or code never is): the repair may empty it.
        const sure = phoneKey || (NUMBER_KEY.test(key) && OWNER_WORD.test(key)) || m[2].startsWith('+');
        if (!sure && !NUMBER_KEY.test(key)) {
            // unsure: the check reports it (the line talks about phones, or the line is minified and nothing can be told), the repair leaves it alone.
            const lineStart = clean.lastIndexOf('\n', m.index) + 1;
            const lineEnd = clean.indexOf('\n', m.index);
            const line = clean.slice(lineStart, lineEnd < 0 ? undefined : lineEnd);
            if (line.length <= 400 && !PHONE_LINE.test(line)) continue;
        }
        out.push({ file, index: m.index, raw: m[0], quote: m[1], digits, kind: 'string', sure });
    }
    for (const m of clean.matchAll(/\b(?:tel|sms):\s*\+?(\d[\d\s().-]{5,18}\d)/gi)) {
        const digits = m[1].replace(/\D/g, '');
        if (digits.length >= 8 && digits.length <= 15) out.push({ file, index: m.index, raw: m[0], digits, kind: 'scheme', sure: true });
    }
    for (const m of clean.matchAll(new RegExp(WA_LINK.source + String.raw`\+?(\d[\d\s-]{5,18}\d)`, 'gi'))) {
        const digits = m[1].replace(/\D/g, '');
        if (digits.length >= 8 && digits.length <= 15) out.push({ file, index: m.index, raw: m[0], digits, kind: 'url', sure: true });
    }
    return out;
}

/** Every WhatsApp link: { kind: 'none' | 'literal' | 'expr', expr? }. */
function waLinks(text) {
    const links = [];
    for (const m of text.matchAll(WA_LINK)) {
        const rest = text.slice(m.index + m[0].length, m.index + m[0].length + 200);
        if (/^\+?\d/.test(rest)) { links.push({ kind: 'literal' }); continue; }
        let expr = null;
        if (rest.startsWith('${')) expr = rest.slice(2, Math.max(2, rest.indexOf('}')));
        else {
            const cat = /^["'`]\s*\+\s*([^;\n]*?)(?=\s*\+\s*["'`]|\s*[;,\n]|$)/.exec(rest);
            if (cat) expr = cat[1];
        }
        links.push(expr ? { kind: 'expr', expr } : { kind: 'none' });
    }
    return links;
}

function declarations(text, name) {
    const re = new RegExp(String.raw`(?:^|[\s;{(,])(?:const|let|var)\s+${name.replace(/\$/g, '\\$')}\s*=\s*([^;\n]+)`, 'g');
    return [...text.matchAll(re)].map((m) => m[1]);
}
function tokensOf(expr) {
    const toks = [];
    for (const m of String(expr).matchAll(/[A-Za-z_$][\w$]*|(["'`])([^"'`]{1,40})\1/g)) {
        const t = m[2] ?? m[0];
        if (!NOT_IDENT.has(t)) toks.push(t);
    }
    return toks;
}
/** Words a recipient expression is made of, following simple `const x = ...` definitions up to three steps. */
function expandedTokens(expr, text) {
    const seen = new Set();
    let frontier = tokensOf(expr);
    for (let depth = 0; depth < 3 && frontier.length; depth++) {
        const next = [];
        for (const t of frontier) {
            if (seen.has(t)) continue;
            seen.add(t);
            if (/^[A-Za-z_$][\w$]*$/.test(t)) for (const rhs of declarations(text, t)) next.push(...tokensOf(rhs));
        }
        frontier = next;
    }
    return [...seen];
}
// Words made of "customer" or "owner" pieces: split camelCase and separators so "customerPhone" and "owner_whatsapp" are read as words.
const words = (t) => t.replace(/([a-z])([A-Z])/g, '$1 $2').replace(/[_-]+/g, ' ');

/** Plain-language problems; empty when the order reaches the owner through an editable, visible setting. */
export function commerceAdvisories(files, { prompt = '' } = {}) {
    const srcs = sources(files);
    const all = srcs.map(([, c]) => c).join('\n');
    const links = waLinks(all);
    const known = promptNumbers(prompt);
    const out = [];
    const hasWa = links.length > 0;

    const found = srcs.flatMap(([p, c]) => literalNumbers(c, p, hasWa));
    const literals = found.filter((l) => relation(l.digits, known) === 'no');
    const lookAlikes = found.filter((l) => relation(l.digits, known) === 'maybe');
    if (literals.length) {
        out.push(`The app contains a literal phone number (${literals.length} place${literals.length > 1 ? 's' : ''}) that the request did not give. A made-up number sends orders to a stranger. Remove every phone number literal: keep the owner's number in one editable settings block (const OWNER_SETTINGS = { whatsappNumber: '' }) that is empty unless the request states the number.`);
    }
    if (lookAlikes.length) {
        out.push(`A phone number in the app (${lookAlikes.length} place${lookAlikes.length > 1 ? 's' : ''}) ends like the number in the request but differs from it (country code or a digit). Use exactly the number from the request, written the way WhatsApp links need it (country code first, no + or spaces).`);
    }
    if (!hasWa) return out;

    let ownerLink = false, customerLink = false, otherLink = false;
    for (const l of links) {
        if (l.kind === 'literal') { otherLink = true; continue; }
        if (l.kind !== 'expr') continue;
        const toks = expandedTokens(l.expr, all).map(words);
        const owner = toks.some((t) => OWNER_WORD.test(t));
        const customer = toks.some((t) => CUSTOMER_WORD.test(t));
        if (owner) ownerLink = true;
        else if (customer) customerLink = true;
        else otherLink = true;
    }
    const settings = /\bOWNER_?SETTINGS\b|\bowner\w*(?:whatsapp|phone|number|contact)\w*|\b(?:whatsapp|phone|number)\w*owner\w*/i.test(all);
    const chooserOnly = links.every((l) => l.kind === 'none');
    if (customerLink) {
        out.push("The WhatsApp link opens a chat with the CUSTOMER's own phone number, so the order never reaches the shop. The recipient must be the owner's number from OWNER_SETTINGS (or the owner's saved number); the customer's phone only goes inside the message text.");
    } else if (!ownerLink && (otherLink || !settings || !chooserOnly)) {
        out.push("The WhatsApp link does not read the OWNER's number from an editable setting. Read it from OWNER_SETTINGS.whatsappNumber (or the owner's saved number) and build the link only from that.");
    }
    const field = [...all.matchAll(/<input\b[^>]*>/gi)].some((m) => OWNER_FIELD.test(m[0]) && PHONE_WORD.test(m[0]));
    if (!field && !customerLink && (ownerLink || settings)) {
        out.push("There is no visible field for the owner to set the WhatsApp number. Add a clearly labelled input (id=\"ownerWhatsappInput\", with a Save button) that is shown when no number is configured and says, in the app's language, that the owner must set their WhatsApp number to receive orders.");
    }
    return out;
}

/** Last resort on final files: empty every phone literal the request did not give, so no stranger's number ships. Acts only on strings named like a phone (or wa.me/tel: links); when unsure it leaves the string, and the advisory above reports it. */
export function repairPlaceholderPhones(files, { prompt = '' } = {}) {
    const known = promptNumbers(prompt);
    const srcs = sources(files);
    const hasWa = srcs.some(([, c]) => new RegExp(WA_LINK.source, 'i').test(c));
    const out = { ...files };
    for (const [file, text] of srcs) {
        let fixed = text;
        for (const l of literalNumbers(text, file, hasWa).filter((x) => x.sure && relation(x.digits, known) === 'no').sort((a, b) => b.index - a.index)) {
            // positions come from a copy with the same length (field hints blanked), so they are valid here; replacing from the end keeps them valid
            const at = l.index;
            if (!fixed.startsWith(l.raw, at)) continue;
            let repl;
            if (l.kind === 'string') repl = `${l.quote}${l.quote}`;
            else if (l.kind === 'scheme') repl = l.raw.replace(/\+?\d[\d\s().-]*\d$/, '');
            else repl = l.raw.replace(/\+?\d[\d\s-]*\d$/, '');
            fixed = fixed.slice(0, at) + repl + fixed.slice(at + l.raw.length);
        }
        if (fixed !== text) out[file] = fixed;
    }
    return out;
}
