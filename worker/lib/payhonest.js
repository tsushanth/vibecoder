// Honest payments in generated apps (flag PAY_HONEST_ENABLED, off by default).
//
// The platform can really run exactly one payment: Stripe Checkout through vibe.pay, in six currencies, on the creator's own Stripe account.
// Everything else a prompt can ask for (Pix, UPI, QRIS, M-Pesa, GCash, bank transfer, a card in a currency the catalog does not list) cannot be
// run or confirmed by a page. In testing, the model answered such prompts with a made-up payment screen that ended in
// "payment successful". This module (1) teaches the model what to build instead, a plain block of payment INSTRUCTIONS with a
// "pay, then send proof" step whose status is never "paid", and (2) rejects the fake patterns so the generator's fix pass sends the page back.
//
// Like lib/packchecks.js (whose patterns it reuses) this is a scanner, not a parser: it judges what is written literally, it never echoes what
// it found, and a determined page can get past it. The money never touches the platform on this path: the buyer pays the owner directly.
// Not wired: assets/hooks-pay.js (see docs/vibe-pay-truth.md for why).
//
// Cost and scope rules (the checks run on every generated or edited app once the flag is on):
//  - Every pattern here is bounded or a plain indexOf scan, and a file is cut at MAX_FILE characters (MAX_TOTAL across files), so the cost is
//    linear in the page size whatever the page contains (test/payhonest/redos.test.mjs times each check on a megabyte of hostile text).
//  - A finding fires only when the page actually implements the faked rail: a pay button or pay function (a "pay action"), a payment method
//    offered to the buyer, a card-number field, a payment destination written in a payment context. Prose that merely mentions Pix, a mortgage
//    "payment simulator", a bill tracker's "mark as paid" or an "expiry" field do not trigger anything.
import { SHARED } from './packchecks.js';

const { RAIL, QR_WORD, codeFiles, foldDigits, stripGraphics } = SHARED;

export const MAX_FILE = 200_000;
export const MAX_TOTAL = 600_000;
const MAX_FILES = 40;

/** Every finding id with a one-line meaning (docs, dashboards and tests read this; the id is what a log line carries). */
export const PAY_HONEST_FINDINGS = {
    PH01: 'a payment success / received message the page cannot know to be true',
    PH02: 'a simulated or fake payment screen or message on a page with a pay button',
    PH03: 'a timer that turns a payment into a success',
    PH04: 'a random approved / declined payment outcome',
    PH05: 'a pay handler that marks the order as paid by itself',
    PH06: 'a card number or security-code input',
    PH07: 'a drawn or generated QR code for a payment',
    PH08: 'a local payment method is offered with no payment-instructions block',
    PH09: 'payment instructions without the "pay, then send proof" step',
    PH10: 'a payment destination (account, UPI id, Pix key, IBAN) the creator never wrote',
    PH11: '"pay by card" offered with no vibe.pay checkout behind it',
    PH12: 'a payment SDK, publishable key or secret key in the page',
    PH13: 'the address bar (?vibe_pay=success) is treated as proof of payment',
};

const RAILS = 'pix|upi|qris|m-?pesa|gcash|bkash|nagad|paynow|promptpay|paytm|phonepe|mercado\\s?pago|oxxo|spei|boleto|zelle|venmo|cash\\s?app|alipay|wechat\\s?pay|dana|ovo|gopay|shopeepay|easypaisa|jazzcash|bank\\s+transfer|wire\\s+transfer|transferencia|transfer[eê]ncia|havale';
const RAIL_EXT = new RegExp(`\\b(?:${RAILS})\\b`, 'i');
const PAY_CTX = /\b(?:pay(?:ing|ment|ments)?|checkout|pagar|pague|pagu[eé]n?|pago|pagos|pagamento|bayar|pembayaran|cobro)\b|[oö]deme|دفع|भुगतान/i;
// a pay button or link, or a function that does the paying: the page implements a payment flow
const PAY_WORDS = /\b(?:pay(?:\s+now|\s+with|\s+via|\s+by)?|pagar(?:\s+ahora)?|pague|bayar(?:\s+sekarang)?|checkout|check\s+out|place\s+order|complete\s+(?:purchase|payment|order)|confirm\s+(?:payment|purchase)|finalizar(?:\s+(?:compra|pedido))?|buy\s+now|comprar\s+ahora)\b|[oö]deme\s+yap/i;
const PAY_TAG = /<(?:button|a|input)\b[^<>]{0,200}>[^<>]{0,80}/gi;
const PAY_FN_NAME = /^(?:pay\w*|\w*pay|\w*pagar\w*|\w*checkout\w*|\w*payment\w*|\w*pagamento\w*|bayar\w*|buy\w*|finali[sz]\w*|place\w*order)$/i;
const NOT_A_PAY_FN = /^(?:render|show|display|load|list|get|update|toggle|mark|set|edit|delete|remove|add|save|sort|filter|format|calc\w*|compute)/i;
const FN_DECL = /\bfunction\s+([A-Za-z_$][\w$]{0,40})\s*\(|\b([A-Za-z_$][\w$]{0,40})\s*=\s*(?:async\s*)?(?:function\b|\([^()]{0,60}\)\s*=>|[A-Za-z_$][\w$]{0,20}\s*=>)/g;
const ONCLICK = /\bon(?:click|submit)\s*=\s*["']\s*([A-Za-z_$][\w$]{0,40})\s*\(/gi;
const GAME_WORDS = /\b(?:coins?|points?|gems?|credits?|tokens?|xp|stars?|monedas?|puntos|moedas?|poin)\b/i;
// "payment ... approved" claims. No sentence break between the two parts, so "Payment: cash on delivery. Order confirmed" is not one.
const CLAIM_A = /(?:payment|pagamento|pago|pembayaran|[oö]deme)[^\n<.!?:;]{0,40}?(?:approved|successful|success|exitoso|aprobado|aprovad[oa]|berhasil|ba[sş]ar[iı]l[iı]|confirmed|confirmad[oa])/gi;
const CLAIM_B = /(?:approved|confirmad[oa]|confirmed|aprovad[oa])[^\n<.!?:;]{0,20}?(?:pix|payment|pagamento)/gi;
const CLAIM_C = /(?:payment|pagamento|pago|pembayaran|[oö]deme)\s+(?:was\s+|has\s+been\s+|is\s+|foi\s+|fue\s+|telah\s+)?(?:received|recebido|recibido|diterima|al[ıi]nd[ıi]|completed|completo|completado|selesai|tamamland[ıi])|thank\s+you\s+for\s+(?:your\s+)?payment|obrigad[oa]\s+pelo\s+pagamento|gracias\s+por\s+(?:tu|su)\s+pago|terima\s+kasih\s+atas\s+pembayaran/gi;
// words that make a "payment ... confirmed" sentence a promise or a condition instead of a claim
const NOT_A_CLAIM = /\b(?:will|once|after|until|when|if|pending|awaiting|await|waiting|not\s+yet|cannot|can'?t|before|to\s+be|should|esperando|aguardando|aguarde|cuando|quando|depois|luego|despu[eé]s|menunggu|setelah|jika|sampai|bekle\w*|sonra|hen[uü]z)\b/i;
const SIM_WORD = '(?:simulat\\w*|simula[cç]\\w*|simulad[oa]|simulasi|fake|mock|demo|fict[ií]c\\w*|falso|palsu|sahte)';
const SIM_PAY = new RegExp(`${SIM_WORD}[\\s\\-:]{0,3}(?:\\w{1,12}\\s+){0,2}(?:payments?|pagamento|pago|pembayaran|[oö]deme|checkout|pix|upi|qris)|(?:payments?|pagamento|pago|pembayaran|[oö]deme|checkout|pix|upi|qris)\\s+(?:\\w{1,12}\\s+){0,2}${SIM_WORD}|in\\s+production,?\\s+(?:integrate|replace|connect)|em\\s+produ[cç][aã]o,?\\s+integre`, 'gi');
// Narrowing (so that ordinary apps are not sent for a fix pass): a page that takes or pretends to take a buyer's money (an amount, a card, a payment
// method, a rail, a checkout or a cart) is judged in full; one that only keeps its own records or plays with game coins is not.
const BUYER_MONEY = /[$\u20ac\u00a3\u20b9\u00a5]\s?\d|\b\d[\d.,]{0,12}\s?(?:usd|eur|gbp|inr|brl|mxn|aud|cad)\b|\b(?:usd|eur|gbp|inr|brl|dollars?|euros?|rupees?|reais|pesos?)\b|\br\$/i;
const BUYER_FLOW = /\b(?:credit\s+card|debit\s+card|card\s+number|payment\s+methods?|check\s?out|place\s+order|add\s+to\s+(?:cart|basket)|shopping\s+(?:cart|basket)|cart|basket|cart[a\u00e3]o|tarjeta|kartu|paypal|apple\s+pay|google\s+pay)\b/i;
// a pay handler that only records a bill, rent, loan or invoice the user keeps track of
const TRACKER_FN = /^(?:pay|paid|pagar|bayar)_?(?:the_?|my_?|a_?)?(?:bills?|rent|invoices?|debts?|loans?|tax(?:es)?|dues?|instal+ments?|emis?|expenses?|mortgage|fines?|utilit(?:y|ies)|contas?|facturas?|faturas?|aluguel|tagihan)(?:_?\w{0,12})?$/i;
// a timer that moves an ORDER along ("order confirmed") says nothing about the payment unless the same text claims the money arrived
const ORDER_STEP = /\b(?:order|pedido|pedidos|sipari[sş])\s+(?:has\s+been\s+|was\s+|is\s+|foi\s+|fue\s+)?(?:confirmed|placed|received|sent|ready|complete|completed|confirmado|enviado|recibido|recebido|realizado|feito|hecho)\b|\b(?:confirmed|placed)\s+order\b/i;
const NOT_PAID_YET = /\b(?:pago|pagamento|payment|pay|paga|pagar)\s+(?:on|at|in|upon|by|later|contra|en|na|no|em|al|a\s+la|when|due)\b[^.!?\n<]{0,30}/gi;
const PAYMENT_DONE = /\b(?:paid|pago|paga|pagamento\s+(?:aprovado|confirmado|recebido)|payment\s+(?:received|successful|approved|confirmed|complete\w*)|dibayar|lunas|[o\u00f6]dendi|approved|aprovad\w*)\b/i;
// an attribute that talks ABOUT a card field (a note, a hint, a help text) is not the field
const NOT_A_FIELD = new Set(['note', 'notes', 'hint', 'help', 'tip', 'tips', 'faq', 'about', 'what', 'why', 'search', 'explain', 'explains', 'learn']);
const CARD_ATTR = /\b(name|id|placeholder|aria-label)\s*=\s*(?:"([^"]{0,80})"|'([^']{0,80})')/g;
const FAKE_TIMER = /\bset(?:Timeout|Interval)\s*\(/g;
const SUCCESS_STATE = /(?:status|state|message|textContent|innerText|innerHTML|title)\s*[=:][^;\n]{0,60}?(?:paid|approved|aprovad\w*|success\w*|confirm\w*|berhasil|lunas|dibayar|[oö]dendi|\bpago\b)/i;
const RANDOM_OUTCOME = /Math\s*\.\s*random\s*\(\s*\)[^;\n]{0,80}?(?:>|<|>=|<=)|(?:approved|declined|rejected|failed|denied)[^;\n]{0,60}Math\s*\.\s*random/i;
const PAID_STATE = [
    /\b(?:status|state|paymentStatus|payment_status|orderStatus)\s*[:=]\s*['"`](?:paid|pago|paga|dibayar|lunas|[oö]dendi|payment_confirmed|payment_received)['"`]/i,
    /\b(?:is_?paid|has_?paid|paid|payment_?done|payment_?complete[d]?)\s*[:=]\s*true\b/i,
    /\bconfirmPayment\s*\(|\bpaymentConfirmed\s*=\s*true/i,
];
const QR_LIB = /\b(?:QRCode|QRious|qrcode(?:\.js|-generator)?|qr-?code-?styling)\b|\bnew\s+QR[A-Za-z]{0,20}\s*\(|\bqrcode\.(?:toCanvas|toDataURL|makeCode)\b/;
const QR_HOST = /api\.qrserver\.com|chart\.googleapis\.com\/chart\?[^"'\s]{0,200}cht=qr|quickchart\.io\/qr|qrcode\.tec-it\.com|qr-?code-?generator/i;
const CARD_BUTTON = /(?:pay|pagar|pagamento|bayar|[oö]deme|pago)\s+(?:with|by|con|com|dengan|ile|via|using|usando)\s+(?:a\s+|your\s+|tu\s+|sua\s+)?(?:credit\s+|debit\s+|cr[eé]dito\s+|d[eé]bito\s+|kredi\s+)?(?:cards?|tarjeta|cart[aã]o|kartu|kart)\b/i;
const PAY_SDK = /js\.stripe\.com|\bStripe\s*\(\s*['"`]pk_|\bpk_(?:live|test)_[A-Za-z0-9]{8,}|\b(?:sk|rk)_(?:live|test)_[A-Za-z0-9]{8,}|checkout\.razorpay\.com|\bRazorpay\s*\(|paypal\.com\/sdk|paypalobjects\.com|mercadopago\.com\/(?:js|sdk)|\bMercadoPago\s*\(|js\.paystack\.co|checkout\.flutterwave\.com|midtrans\.com\/snap|xendit\.co/i;
// a payment method offered to the buyer (not prose about it)
const OFFER_VERB = new RegExp(`\\b(?:pay|pague|pagar|bayar|paga)\\s+(?:with|via|by|using|through|con|com|por|pelo|usando|lewat|melalui|dengan|ile)\\s+(?:\\w{1,15}\\s+){0,2}(?:${RAILS})\\b`, 'i');
const OFFER_UI = new RegExp(`<(?:button|label|option|a)\\b[^<>]{0,120}>[^<>]{0,40}?\\b(?:${RAILS})\\b`, 'i');
const OFFER_LIST = new RegExp(`(?:payment\\s+(?:methods?|options?)|formas?\\s+de\\s+pagamento|m[eé]todos?\\s+de\\s+pago|metode\\s+pembayaran|[oö]deme\\s+y[oö]ntemi)\\s*[:\\-]?\\s*[^<.\\n]{0,60}?\\b(?:${RAILS})\\b`, 'i');

const UPI_VPA = /\b[A-Za-z0-9][A-Za-z0-9._-]{1,40}@(?:ok(?:axis|sbi|hdfcbank|icici)|ybl|ibl|axl|paytm|apl|upi|sbi|hdfcbank|icici|axisbank|kotak|idfcbank|pnb|boi|cnrb|aubank|indus|fbl|yesbank|ptyes|ptaxis|pthdfc|ptsbi|jupiteraxis|slc|fam|freecharge)\b/gi;
const UPI_LINK = /\bupi:\/\/pay\?[^"'`\s<]{0,300}?\bpa=([^&"'`\s<]{1,100})/gi;
const PIX_PAYLOAD = /000201[0-9A-Za-z.*\-+ ]{20,200}6304[0-9A-F]{4}/g;
const PIX_UUID = /\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi;
const BR_PHONE = /\+55[\s().-]{0,3}\d{2}[\s().-]{0,3}9?\d{4}[\s.-]{0,2}\d{4}/g;
const BR_TAX_ID = /\b\d{3}\.\d{3}\.\d{3}-\d{2}\b|\b\d{2}\.\d{3}\.\d{3}\/\d{4}-\d{2}\b/g;
const IBAN = /\b[A-Z]{2}\d{2}(?: ?[A-Z0-9]{4}){2,7}(?: ?[A-Z0-9]{1,4})?\b/g;
const CLABE = /\b\d{18}\b/g;
const MPESA_NUM = /\b(?:pay\s*bill|paybill|till(?:\s*number)?|buy\s*goods)\b[^\d\n]{0,30}(\d{5,8})\b/gi;
const ACCOUNT_NUM = /(?:account|acct|a\/c|cuenta|conta|rekening|hesap)\s{0,3}(?:no\.?|number|num|n[uú]mero|nomor)?[^\d\n]{0,12}(\d{8,20})\b/gi;
const DEST_CTX = /(?:pay|pago|pague|bayar|iban|clabe|spei|pix|upi|account|conta|cuenta|rekening|transfer|bank|banco|hesap)/i;

const alnum = (s) => String(s).toUpperCase().replace(/[^A-Z0-9]/g, '');
function ibanOk(v) {
    const s = alnum(v);
    if (s.length < 15 || s.length > 34) return false;
    const r = s.slice(4) + s.slice(0, 4);
    let rem = 0;
    for (const ch of r) for (const d of (ch >= 'A' ? String(ch.charCodeAt(0) - 55) : ch)) rem = (rem * 10 + Number(d)) % 97;
    return rem === 1;
}
function clabeOk(v) {
    if (!/^\d{18}$/.test(v)) return false;
    const w = [3, 7, 1];
    let sum = 0;
    for (let i = 0; i < 17; i++) sum += (Number(v[i]) * w[i % 3]) % 10;
    return (10 - (sum % 10)) % 10 === Number(v[17]);
}

const PLATFORM_FILE = /(^|\/)(?:vibe|hooks|hooks-pay)\.js$|(^|\/)pack\.config\.js$/;
const tag = (id, msg) => `[${id}] ${msg}`;
const MAX_HITS = 400; // matches examined per pattern per file

/** Calls fn(match) for the first MAX_HITS matches of a global regex; stops early when fn returns true. Returns whether it stopped early. */
function each(re, text, fn) {
    re.lastIndex = 0;
    let m, n = 0;
    while (n++ < MAX_HITS && (m = re.exec(text))) { if (fn(m)) return true; if (m[0].length === 0) re.lastIndex++; }
    return false;
}
const win = (text, i, len, span) => text.slice(Math.max(0, i - span), i + len + span);

/** True when an attribute of this (lower-cased) input tag names a card number or a security code, unless it is only talking about one: a note, a hint, a help text, a long sentence. */
function cardAttribute(t) {
    CARD_ATTR.lastIndex = 0;
    let m, n = 0;
    while (n++ < 8 && (m = CARD_ATTR.exec(t))) {
        const v = m[2] ?? m[3] ?? '';
        if (v.split(/[^a-z0-9]+/).some((w) => NOT_A_FIELD.has(w))) continue;
        if (/cvv|cvc/.test(v)) return true;
        if (/card[\s_-]{0,3}(?:number|no\b|num\b)/.test(v) && !((m[1] === 'placeholder' || m[1] === 'aria-label') && v.length > 40)) return true;
    }
    return false;
}

/** Card-number or security-code inputs, by scanning each <input> tag within a bounded window (a plain indexOf walk, linear in the page). An "expiry" field alone is not a card form. */
function hasCardNumberField(raw) {
    const lower = raw.toLowerCase();
    let from = 0, n = 0;
    for (;;) {
        const i = lower.indexOf('<input', from);
        if (i < 0 || n++ >= 3000) return false;
        from = i + 6;
        let end = lower.indexOf('>', i); if (end < 0 || end - i > 400) end = i + 400;
        const t = lower.slice(i, end);
        if (/autocomplete\s*=\s*["']?cc-(?:number|csc)/.test(t)) return true;
        if (cardAttribute(t)) return true;
    }
}

/** Does the page have a pay button, a pay link or a pay function? */
function hasPayAction(text) {
    if (each(PAY_TAG, text, (m) => PAY_WORDS.test(m[0]))) return true;
    if (each(ONCLICK, text, (m) => PAY_FN_NAME.test(m[1]) && !NOT_A_PAY_FN.test(m[1]))) return true;
    return each(FN_DECL, text, (m) => { const name = m[1] || m[2]; return PAY_FN_NAME.test(name) && !NOT_A_PAY_FN.test(name); });
}

/** The name of the function a position sits in (the nearest declaration before it, within 600 characters), or ''. */
function enclosingFn(raw, i) {
    const before = raw.slice(Math.max(0, i - 600), i);
    let last = '';
    each(FN_DECL, before, (m) => { last = m[1] || m[2]; return false; });
    return last;
}

/** True when `vibe.pay.confirm(` is used and its result's `.paid` is read shortly after: the success message is gated on the platform's answer. */
function confirmGated(raw) {
    let from = 0, n = 0;
    for (;;) {
        const m = /\bvibe\s*\.\s*pay\s*\.\s*confirm\b/g;
        m.lastIndex = from;
        const r = m.exec(raw);
        if (!r || n++ >= 50) return false;
        from = r.index + r[0].length;
        if (/\.\s*paid\b/.test(raw.slice(from, from + 1500))) return true;
    }
}

/** Every payment destination written literally in `text`, as normalised strings. Only what reads like a real destination: UPI ids, Pix payloads and keys, valid IBANs and CLABEs, paybill and till numbers, account numbers. */
export function paymentIdentifiers(text) {
    const out = new Set();
    const add = (v) => { const n = alnum(v); if (n.length >= 5) out.add(n); };
    const addPhone = (v) => { const n = alnum(v); out.add(/^55\d{10,11}$/.test(n) ? n.slice(2) : n); }; // the national part: it is a substring of the same number written with or without +55
    each(UPI_VPA, text, (m) => { add(m[0]); });
    each(UPI_LINK, text, (m) => { try { add(decodeURIComponent(m[1])); } catch { add(m[1]); } });
    each(PIX_PAYLOAD, text, (m) => { add(m[0]); });
    if (/br\.gov\.bcb\.pix/i.test(text)) out.add('BRGOVBCBPIX');
    const pixAt = [];
    each(/\bpix\b/gi, text, (m) => { pixAt.push(m.index); });
    if (pixAt.length) {
        const near = (i, len) => pixAt.some((p) => i >= p - 250 && i <= p + 250 + len);
        each(PIX_UUID, text, (m) => { if (near(m.index, m[0].length)) add(m[0]); });
        each(BR_PHONE, text, (m) => { if (near(m.index, m[0].length)) addPhone(m[0]); });
        each(BR_TAX_ID, text, (m) => { if (near(m.index, m[0].length)) add(m[0]); });
    }
    each(IBAN, text, (m) => { if (ibanOk(m[0]) && DEST_CTX.test(win(text, m.index, m[0].length, 300))) add(m[0]); });
    each(CLABE, text, (m) => { if (clabeOk(m[0]) && DEST_CTX.test(win(text, m.index, m[0].length, 300))) add(m[0]); });
    each(MPESA_NUM, text, (m) => { add(m[1]); });
    each(ACCOUNT_NUM, text, (m) => { add(m[1]); });
    return out;
}

/**
 * files: the app's files. opts.enabled: false returns []. opts.knownText: what the creator wrote (the prompt, and for an edit the earlier
 * version of the app); a payment destination in the page that is not in it is an invented one. opts.changedPaths: for an edit, the paths the
 * model changed; only those files are judged (the rest are the creator's saved app and are only read for context).
 * Returns problem strings, each starting with its finding id ("[PH03] ...").
 */
export function payHonestProblems(files, { enabled = false, knownText = '', changedPaths } = {}) {
    if (!enabled || !files || typeof files !== 'object') return [];
    const problems = [];
    const once = (id, msg) => { const p = tag(id, msg); if (!problems.includes(p)) problems.push(p); };
    const changed = changedPaths ? new Set(changedPaths) : null;
    const app = [];
    let total = 0;
    for (const [p, c] of codeFiles(files)) {
        if (PLATFORM_FILE.test(p) || app.length >= MAX_FILES) continue;
        const room = Math.min(MAX_FILE, MAX_TOTAL - total);
        if (room <= 0) break;
        const raw = c.length > room ? c.slice(0, room) : c;
        total += raw.length;
        const fold = foldDigits(raw);
        app.push({ path: p, raw, fold, text: stripGraphics(fold), judged: !changed || changed.has(p) });
    }
    if (!app.length) return problems;
    const all = app.map((f) => f.fold).join('\n');
    const checkout = /\bvibe\s*\.\s*pay\s*\.\s*checkout\b/.test(all);
    const payAction = app.some((f) => hasPayAction(f.text)); // the app (any file) has a pay button, pay link or pay function
    const near = (text, i, len, re, span = 300) => re.test(win(text, i, len, span));
    let buyer; // does any file take or pretend to take a buyer's money? (computed once, only when a narrowing needs it)
    const buyerFlow = () => (buyer ??= BUYER_MONEY.test(all) || BUYER_FLOW.test(all) || RAIL_EXT.test(all));
    const gameOnly = (text, i, len) => GAME_WORDS.test(win(text, i, len, 300)) && !buyerFlow(); // game coins, no money anywhere on the page

    for (const f of app) {
        if (!f.judged) continue;
        const railNamed = RAIL_EXT.test(f.text);
        const gated = confirmGated(f.fold);
        // PH01 a success or received message, unless the page shows it only after `vibe.pay.confirm()` says paid
        if (!gated && (payAction || railNamed)) {
            for (const re of [CLAIM_A, CLAIM_B, CLAIM_C]) {
                if (each(re, f.text, (m) => !NOT_A_CLAIM.test(win(f.text, m.index, m[0].length, 60)) && !GAME_WORDS.test(win(f.text, m.index, m[0].length, 80)))) {
                    once('PH01', 'the page says a payment succeeded, was received or was confirmed, but a page cannot know that: remove the message. For Stripe, show it only when `(await vibe.pay.confirm()).paid` is true; for any other payment method show "awaiting payment" and the payment instructions');
                    break;
                }
            }
        }
        // PH02 simulated payments (on a page that has a pay button)
        if (payAction && each(SIM_PAY, f.text, (m) => near(f.text, m.index, m[0].length, PAY_CTX, 200))) once('PH02', 'a simulated or fake payment screen or message was found: remove it. A page can neither take nor confirm a payment outside vibe.pay; show the payment instructions instead');
        // PH03 timers that end a payment step with a success
        if (payAction && each(FAKE_TIMER, f.raw, (m) => {
            const w = f.raw.slice(m.index, m.index + 500);
            if (!(SUCCESS_STATE.test(w) || PAID_STATE.some((re) => re.test(w))) || !near(f.raw, m.index, 0, PAY_CTX, 500)) return false;
            if (gameOnly(f.raw, m.index, 0)) return false;
            return !(ORDER_STEP.test(w) && !PAYMENT_DONE.test(w.replace(NOT_PAID_YET, ''))); // an order step with no claim that money arrived is only a delay
        })) once('PH03', 'a timer ends a payment step with a success state or message: a payment is not done because time passed. Remove it; show the payment instructions and the "pay, then send proof" step');
        // PH04 random outcomes
        const rnd = payAction ? RANDOM_OUTCOME.exec(f.raw.slice(0, MAX_FILE)) : null;
        if (rnd && near(f.raw, rnd.index, rnd[0].length, PAY_CTX, 500) && !gameOnly(f.raw, rnd.index, rnd[0].length)) once('PH04', 'a random approved or declined payment result was found: remove it. Payments are never simulated in the page');
        // PH05 a pay handler that marks the order paid
        if (!checkout) {
            for (const re of PAID_STATE) {
                const g = new RegExp(re.source, re.flags + 'g');
                if (each(g, f.raw, (m) => {
                    const fn = enclosingFn(f.raw, m.index);
                    if (!(fn && PAY_FN_NAME.test(fn) && !NOT_A_PAY_FN.test(fn))) return false;
                    return !(TRACKER_FN.test(fn) && !buyerFlow()) && !gameOnly(f.raw, m.index, m[0].length);
                })) { once('PH05', 'a function that handles the pay button sets the order to paid by itself: only Stripe (read through vibe.pay.confirm) or the shop owner can say a payment arrived. Keep the status "awaiting payment" until then'); break; }
            }
        }
        // PH06 card number or security-code inputs
        if (hasCardNumberField(f.raw)) once('PH06', 'a card-number or security-code input was found: a page must never collect payment details. Use vibe.pay.checkout (Stripe\'s own page) or show payment instructions');
        // PH07 QR codes drawn or generated for a payment
        if (each(new RegExp(RAIL.source, 'gi'), f.text, (m) => near(f.text, m.index, m[0].length, QR_WORD, 300) && near(f.text, m.index, m[0].length, PAY_CTX, 300))) once('PH07', 'a Pix / UPI / QRIS payment screen with a QR code was found: do not draw or generate a QR code for a payment. Show the payment instructions as plain text the creator wrote');
        for (const re of [QR_LIB, QR_HOST]) {
            const g = new RegExp(re.source, re.flags.replace('g', '') + 'g');
            if (each(g, f.raw, (m) => near(f.raw, m.index, m[0].length, PAY_CTX, 400) || near(f.raw, m.index, m[0].length, RAIL_EXT, 400))) { once('PH07', 'a QR code is generated for a payment: a page must not draw a payment QR. Show the payment instructions as plain text the creator wrote'); break; }
        }
        // PH11 "pay by card" with no real checkout behind it
        if (!checkout && CARD_BUTTON.test(f.text)) once('PH11', 'the page offers to pay by card but there is no vibe.pay.checkout behind it: a page cannot take cards. Use vibe.pay (Stripe) for a card in a catalog currency, otherwise show payment instructions and do not mention card payment');
        // PH12 payment SDKs and keys
        if (PAY_SDK.test(f.raw)) once('PH12', 'a payment SDK, publishable key or secret key was found in the page: never add one. Card payments go only through vibe.pay (Stripe Checkout with the creator\'s own key stored on the platform)');
        // PH13 the address bar as proof
        if (!gated && /\bvibe_pay\b/.test(f.raw) && /\bsuccess\b/.test(f.raw)) once('PH13', 'the page reads ?vibe_pay=success from the address bar as if it proved payment: anyone can type that. Call `var r = await vibe.pay.confirm()` and show the thank-you only inside `if (r.paid)`');
    }

    // PH08 / PH09 / PH10: a local payment method needs the instruction block, its proof step, and only destinations the creator wrote
    const offered = app.some((f) => f.judged && (OFFER_VERB.test(f.text) || OFFER_UI.test(f.text) || OFFER_LIST.test(f.text)));
    const hasBlock = /\bdata-pay-instructions\b/.test(all);
    if (offered && !hasBlock) once('PH08', 'the page offers a payment method it cannot run (Pix, UPI, QRIS, M-Pesa, bank transfer, ...) but has no payment-instructions block: add <section data-pay-instructions> with the method and the details the creator wrote, and a <p data-pay-proof> line telling the buyer to pay, then send the proof');
    if (hasBlock && app.some((f) => f.judged && /\bdata-pay-instructions\b/.test(f.raw))) {
        let proof = false;
        for (const f of app) each(/\bdata-pay-proof\b[^>]{0,200}>/g, f.raw, (m) => { if (f.raw.slice(m.index + m[0].length, m.index + m[0].length + 400).replace(/<[^>]{0,200}>/g, ' ').replace(/\s+/g, ' ').trim().length >= 12) proof = true; return proof; });
        if (!proof) once('PH09', 'the payment instructions have no "pay, then send proof" step: add <p data-pay-proof> telling the buyer to pay first and then send the proof (a screenshot or receipt) to the shop, and say the order stays awaiting payment until the shop confirms it');
    }
    const known = alnum(knownText);
    for (const f of app) {
        if (!f.judged) continue;
        for (const id of paymentIdentifiers(f.fold)) {
            if (!known.includes(id)) { once('PH10', 'a payment destination (account number, UPI id, Pix key, IBAN or similar) is written in the page but the creator never gave it: never invent or example one. Use only details the creator wrote in their request; if they gave none, say the shop will send its payment details after the order'); break; }
        }
    }
    return problems;
}

/** The finding ids in a problems list (for log lines): ["PH03", "PH08"]. */
export const findingIds = (problems) => [...new Set(problems.map((p) => /^\[(PH\d\d)\]/.exec(p)?.[1]).filter(Boolean))];
/** True for a problem this module produced (the generator ships such a draft with a warning instead of failing the build). */
export const isHonestProblem = (p) => /^\[PH\d\d\] /.test(String(p));

export const PAY_HONEST_RULES = `
## Payments the platform cannot run (honest payments)
The ONLY payment a page can really run is Stripe through vibe.pay (usd, eur, gbp, cad, aud, inr, on the creator's own Stripe account). Pix, UPI, QRIS, M-Pesa, GCash, bank transfer, and a card in any other currency cannot be run or confirmed by a page, so NEVER build a payment screen for them: no pop-up, no "processing" step, no "payment successful" or "payment received" message, no simulation, no QR code you draw or generate, no card, expiry or security-code input, and no payment SDK or key.
- Build instead a plain block of payment INSTRUCTIONS:
  <section data-pay-instructions><h2>How to pay</h2><p>Method: Pix</p><p data-pay-detail>Key: THE-DETAIL-THE-CREATOR-WROTE</p><p data-pay-proof>Pay first, then send the proof of payment (a screenshot or receipt) to the shop on WhatsApp. Your order stays "awaiting payment" until the shop confirms it.</p></section>
  Write all of it in the page's language. The "pay, then send proof" line (data-pay-proof) is required whenever the block exists. Offer a copy button for each detail with navigator.clipboard (catch failures and keep the text selectable).
- Use ONLY payment details the creator wrote in their request (an account number, a UPI id, a Pix key, an IBAN, a link they gave), exactly as written. NEVER invent, complete, guess or example one, not even a fake one. If the creator gave none, write "The shop will send its payment details after your order" and keep the proof step.
- An order made this way has the status "awaiting payment" and nothing in the page ever changes it to "paid": no timer, no random result, no button that marks it paid for the buyer. (A button on an owner-only screen where the shop owner records that money arrived is fine.)
- If the shop sends orders on WhatsApp with hooks.order.send, put the payment method in its optional payment text; the shop owner confirms receipt there.
- Stripe (vibe.pay) stays the right choice for a card in usd, eur, gbp, cad, aud or inr. NEVER trust the address bar after the buyer returns from Stripe: ?vibe_pay=success proves nothing, anyone can type it. Call \`var r = await vibe.pay.confirm();\` (it reads session_id from the address bar itself, waits a few seconds for Stripe, and resolves { paid, state, order }) and show the thank-you or unlock anything ONLY inside \`if (r.paid)\`.
- confirm gives the CURRENT state each time you ask, so ask again whenever the page must know (on every load of a screen that unlocks something), not once: state is "paid", "pending" (we are confirming, this can take a moment), "expired", "unknown", "refunded", "disputed", "cancelled" or "past_due". Anything but paid:true means NOT paid: lock it again. A subscription item is paid only while its subscription is active; never treat it as "once paid, always paid". Catch its errors (a 404 means confirming is not available here: say the shop will confirm the payment).
- The check runs in the visitor's browser, so it keeps honest visitors honest and nothing more: never describe content as "protected", "secure" or "locked for good", and never put anything secret behind it. Keep the session_id in the page's own code only for the confirm call.
- Never claim more than is true: no "secure payment" badges, no "payment protected", no receipts you generated.
`;

export const withPayHonestRules = (rules, enabled) => {
    if (!enabled) return rules;
    // the base vibe.pay rules still say to read ?vibe_pay=success and thank the buyer; with this flag on that instruction is replaced by the confirm rules below
    const base = rules.replace(/read it with URLSearchParams and show a thank-you or a "payment cancelled" message/, 'treat ?vibe_pay=cancel as "payment cancelled", and treat ?vibe_pay=success as NOTHING until vibe.pay.confirm() says paid (see "Payments the platform cannot run")');
    return `${base}\n${PAY_HONEST_RULES}`;
};
