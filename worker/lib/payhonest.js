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
import { SHARED } from './packchecks.js';

const { RAIL, SIMULATION, PAY_CLAIM, CARD_INPUT, QR_WORD, codeFiles, foldDigits, stripGraphics } = SHARED;

/** Every finding id with a one-line meaning (docs, dashboards and tests read this; the id is what a log line carries). */
export const PAY_HONEST_FINDINGS = {
    PH01: 'a payment success / received message the page cannot know to be true',
    PH02: 'a simulated or fake payment screen or message',
    PH03: 'a timer that turns a payment into a success',
    PH04: 'a random approved / declined payment outcome',
    PH05: 'the page marks an order as paid by itself',
    PH06: 'a card number, expiry or security-code input',
    PH07: 'a drawn or generated QR code for a payment',
    PH08: 'a local payment method is offered with no payment-instructions block',
    PH09: 'payment instructions without the "pay, then send proof" step',
    PH10: 'a payment destination (account, UPI id, Pix key, IBAN) the creator never wrote',
    PH11: '"pay by card" offered with no vibe.pay checkout behind it',
    PH12: 'a payment SDK, publishable key or secret key in the page',
    PH13: 'the address bar (?vibe_pay=success) is treated as proof of payment',
};

// local rails and manual methods: things a page cannot run or confirm
const RAIL_EXT = /\b(?:pix|upi|qris|m-?pesa|gcash|bkash|nagad|paynow|promptpay|paytm|phonepe|mercado\s?pago|oxxo|spei|boleto|zelle|venmo|cash\s?app|alipay|wechat\s?pay|dana|ovo|gopay|shopeepay|easypaisa|jazzcash|bank\s+transfer|wire\s+transfer|transferencia|transfer[eê]ncia|havale|eft)\b/i;
const PAY_CTX = /\b(?:pay(?:ing|ment|ments)?|checkout|pagar|pague|pagu[eé]n?|pago|pagos|pagamento|bayar|pembayaran|cobro)\b|[oö]deme|دفع|भुगतान/i;
const CLAIM_RECEIVED = /(?:payment|pagamento|pago|pembayaran|[oö]deme)\s+(?:was\s+|has\s+been\s+|is\s+|foi\s+|fue\s+|telah\s+)?(?:received|recebido|recibido|diterima|al[ıi]nd[ıi]|completed|completo|completado|selesai|tamamland[ıi])|thank\s+you\s+for\s+(?:your\s+)?payment|obrigad[oa]\s+pelo\s+pagamento|gracias\s+por\s+(?:tu|su)\s+pago|terima\s+kasih\s+atas\s+pembayaran/i;
// words that make a "payment ... confirmed" sentence a promise or a condition instead of a claim
const NOT_A_CLAIM = /\b(?:will|once|after|until|when|if|pending|awaiting|await|waiting|not\s+yet|cannot|can'?t|before|to\s+be|should|esperando|aguardando|aguarde|cuando|quando|depois|luego|despu[eé]s|menunggu|setelah|jika|sampai|bekle\w*|sonra|hen[uü]z)\b/i;
const OWNER_SIDE = /owner|admin|dashboard|panel|dono|due[nñ]o|pemilik|y[oö]netici|merchant|seller|vendor/i;
const FAKE_TIMER = /\bset(?:Timeout|Interval)\s*\(/g;
const SUCCESS_WORD = /paid|success|approved|confirm|aprobad|aprovad|berhasil|ba[sş]ar[iı]l[iı]|lunas|dibayar|[oö]dendi|\bpago\b/i;
const RANDOM_OUTCOME = /Math\s*\.\s*random\s*\(\s*\)[^;\n]{0,80}?(?:>|<|>=|<=)|(?:approved|declined|rejected|failed|denied)[^;\n]{0,60}Math\s*\.\s*random/i;
const PAID_STATE = [
    /\b(?:status|state|paymentStatus|payment_status|orderStatus)\s*[:=]\s*['"`](?:paid|pago|paga|dibayar|lunas|[oö]dendi|payment_confirmed|payment_received)['"`]/i,
    /\b(?:is_?paid|has_?paid|paid|payment_?done|payment_?complete[d]?)\s*[:=]\s*true\b/i,
    /\bmark(?:As)?Paid\s*\(|\bset(?:Is)?Paid\s*\(\s*true|\bconfirmPayment\s*\(|\bpaymentConfirmed\s*=\s*true/i,
];
const QR_LIB = /\b(?:QRCode|QRious|qrcode(?:\.js|-generator)?|qr-?code-?styling)\b|\bnew\s+QR[A-Za-z]*\s*\(|\bqrcode\.(?:toCanvas|toDataURL|makeCode)\b/;
const QR_HOST = /api\.qrserver\.com|chart\.googleapis\.com\/chart\?[^"'\s]*cht=qr|quickchart\.io\/qr|qrcode\.tec-it\.com|qr-?code-?generator/i;
const CARD_BUTTON = /(?:pay|pagar|pagamento|bayar|[oö]deme|pago)\s+(?:with|by|con|com|dengan|ile|via|using|usando)\s+(?:a\s+|your\s+|tu\s+|sua\s+)?(?:credit\s+|debit\s+|cr[eé]dito\s+|d[eé]bito\s+|kredi\s+)?(?:cards?|tarjeta|cart[aã]o|kartu|kart)\b/i;
const PAY_SDK = /js\.stripe\.com|\bStripe\s*\(\s*['"`]pk_|\bpk_(?:live|test)_[A-Za-z0-9]{8,}|\b(?:sk|rk)_(?:live|test)_[A-Za-z0-9]{8,}|checkout\.razorpay\.com|\bRazorpay\s*\(|paypal\.com\/sdk|paypalobjects\.com|mercadopago\.com\/(?:js|sdk)|\bMercadoPago\s*\(|js\.paystack\.co|checkout\.flutterwave\.com|midtrans\.com\/snap|xendit\.co/i;

const UPI_VPA = /\b[A-Za-z0-9][A-Za-z0-9._-]{1,63}@(?:ok(?:axis|sbi|hdfcbank|icici)|ybl|ibl|axl|paytm|apl|upi|sbi|hdfcbank|icici|axisbank|kotak|idfcbank|pnb|boi|cnrb|aubank|indus|fbl|yesbank|ptyes|ptaxis|pthdfc|ptsbi|jupiteraxis|slc|fam|freecharge)\b/gi;
const UPI_LINK = /\bupi:\/\/pay\?[^"'`\s<]*\bpa=([^&"'`\s<]+)/gi;
const PIX_PAYLOAD = /000201[0-9A-Za-z.*\-+ ]{20,}6304[0-9A-F]{4}/g;
const PIX_UUID = /\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi;
const BR_PHONE = /\+55[\s().-]*\d{2}[\s().-]*9?\d{4}[\s.-]*\d{4}/g;
const BR_TAX_ID = /\b\d{3}\.\d{3}\.\d{3}-\d{2}\b|\b\d{2}\.\d{3}\.\d{3}\/\d{4}-\d{2}\b/g;
const IBAN = /\b[A-Z]{2}\d{2}(?:[ ]?[A-Z0-9]{4}){2,7}(?:[ ]?[A-Z0-9]{1,4})?\b/g;
const CLABE = /\b\d{18}\b/g;
const MPESA_NUM = /\b(?:pay\s*bill|paybill|till(?:\s*number)?|buy\s*goods)\b[^\d\n]{0,30}(\d{5,8})\b/gi;
const ACCOUNT_NUM = /(?:account|acct|a\/c|cuenta|conta|rekening|hesap)\s*(?:no\.?|number|num|n[uú]mero|nomor)?[^\d\n]{0,12}(\d{8,20})\b/gi;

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

/** Every payment destination written literally in `text`, as normalised strings. Only what reads like a real destination: UPI ids, Pix payloads and keys, valid IBANs and CLABEs, paybill and till numbers, account numbers. */
export function paymentIdentifiers(text) {
    const out = new Set();
    const add = (v) => { const n = alnum(v); if (n.length >= 5) out.add(n); };
    for (const m of text.matchAll(UPI_VPA)) add(m[0]);
    for (const m of text.matchAll(UPI_LINK)) add(decodeURIComponent(m[1].replace(/%(?![0-9A-Fa-f]{2})/g, '%25')));
    for (const m of text.matchAll(PIX_PAYLOAD)) add(m[0]);
    if (/br\.gov\.bcb\.pix/i.test(text)) out.add('BRGOVBCBPIX');
    const pixAt = [...text.matchAll(/\bpix\b/gi)].map((m) => m.index);
    if (pixAt.length) {
        const near = (i, len) => pixAt.some((p) => i >= p - 250 && i <= p + 250 + len);
        for (const re of [PIX_UUID, BR_PHONE, BR_TAX_ID]) for (const m of text.matchAll(re)) if (near(m.index, m[0].length)) add(m[0]);
    }
    for (const m of text.matchAll(IBAN)) if (ibanOk(m[0])) add(m[0]);
    for (const m of text.matchAll(CLABE)) if (clabeOk(m[0])) add(m[0]);
    for (const m of text.matchAll(MPESA_NUM)) add(m[1]);
    for (const m of text.matchAll(ACCOUNT_NUM)) add(m[1]);
    return out;
}

/**
 * files: the app's files. opts.enabled: false returns []. opts.knownText: what the creator wrote (the prompt, and for an edit the earlier
 * version of the app); a payment destination in the page that is not in it is an invented one.
 * Returns problem strings, each starting with its finding id ("[PH03] ...").
 */
export function payHonestProblems(files, { enabled = false, knownText = '' } = {}) {
    if (!enabled || !files || typeof files !== 'object') return [];
    const problems = [];
    const once = (id, msg) => { const p = tag(id, msg); if (!problems.includes(p)) problems.push(p); };
    const app = [];
    for (const [p, c] of codeFiles(files)) {
        if (PLATFORM_FILE.test(p)) continue;
        const fold = foldDigits(c);
        app.push({ path: p, raw: c, text: stripGraphics(fold), fold });
    }
    if (!app.length) return problems;
    const all = app.map((f) => f.fold).join('\n');
    const confirms = /\bvibe\s*\.\s*pay\s*\.\s*confirm\b/.test(all);
    const checkout = /\bvibe\s*\.\s*pay\s*\.\s*checkout\b/.test(all);
    const near = (text, i, len, re, span = 300) => re.test(text.slice(Math.max(0, i - span), i + len + span));

    for (const f of app) {
        // PH01 a success or received message, unless the page confirms with the platform before showing it
        if (!confirms) {
            for (const re of [PAY_CLAIM, CLAIM_RECEIVED]) {
                const g = new RegExp(re.source, re.flags.includes('g') ? re.flags : `${re.flags}g`);
                for (const m of f.text.matchAll(g)) {
                    if (NOT_A_CLAIM.test(f.text.slice(Math.max(0, m.index - 60), m.index + m[0].length))) continue;
                    once('PH01', 'the page says a payment succeeded, was received or was confirmed, but a page cannot know that: remove the message. For Stripe, show it only when `await vibe.pay.confirm()` returns paid; for any other payment method show "awaiting payment" and the payment instructions');
                    break;
                }
            }
        }
        // PH02 simulated payments
        for (const m of f.text.matchAll(SIMULATION)) {
            if (near(f.text, m.index, m[0].length, PAY_CTX, 200)) { once('PH02', 'a simulated or fake payment screen or message was found: remove it. A page can neither take nor confirm a payment outside vibe.pay; show the payment instructions instead'); break; }
        }
        // PH03 timers
        for (const m of f.raw.matchAll(FAKE_TIMER)) {
            const win = f.raw.slice(m.index, m.index + 500);
            if (SUCCESS_WORD.test(win) && near(f.raw, m.index, 0, PAY_CTX, 500) && !OWNER_SIDE.test(win)) { once('PH03', 'a timer ends a payment step with a success state or message: a payment is not done because time passed. Remove it; show the payment instructions and the "pay, then send proof" step'); break; }
        }
        // PH04 random outcomes
        const rnd = RANDOM_OUTCOME.exec(f.raw);
        if (rnd && near(f.raw, rnd.index, rnd[0].length, PAY_CTX, 500)) once('PH04', 'a random approved or declined payment result was found: remove it. Payments are never simulated in the page');
        // PH05 a page that marks a payment as paid
        for (const re of PAID_STATE) {
            const m = re.exec(f.raw);
            if (m && near(f.raw, m.index, m[0].length, PAY_CTX, 400) && !near(f.raw, m.index, m[0].length, OWNER_SIDE, 150)) { once('PH05', 'the page sets an order or payment to paid by itself: only Stripe (read through vibe.pay.confirm) or the shop owner can say a payment arrived. Keep the status "awaiting payment" until then'); break; }
        }
        // PH06 card inputs
        if (CARD_INPUT.test(f.raw)) once('PH06', 'a card-number, expiry or security-code input was found: a page must never collect payment details. Use vibe.pay.checkout (Stripe\'s own page) or show payment instructions');
        // PH07 QR codes drawn or generated for a payment
        for (const m of f.text.matchAll(new RegExp(RAIL.source, 'gi'))) {
            if (near(f.text, m.index, m[0].length, QR_WORD, 300)) { once('PH07', 'a Pix / UPI / QRIS payment screen with a QR code was found: do not draw or generate a QR code for a payment. Show the payment instructions as plain text the creator wrote'); break; }
        }
        const lib = QR_LIB.exec(f.raw), host = QR_HOST.exec(f.raw);
        for (const m of [lib, host]) if (m && near(f.raw, m.index, m[0].length, new RegExp(`${PAY_CTX.source}|${RAIL_EXT.source}`, 'i'), 400)) { once('PH07', 'a QR code is generated for a payment: a page must not draw a payment QR. Show the payment instructions as plain text the creator wrote'); break; }
        // PH11 "pay by card" with no real checkout behind it
        if (!checkout && CARD_BUTTON.test(f.text)) once('PH11', 'the page offers to pay by card but there is no vibe.pay.checkout behind it: a page cannot take cards. Use vibe.pay (Stripe) for a card in a catalog currency, otherwise show payment instructions and do not mention card payment');
        // PH12 payment SDKs and keys
        if (PAY_SDK.test(f.raw)) once('PH12', 'a payment SDK, publishable key or secret key was found in the page: never add one. Card payments go only through vibe.pay (Stripe Checkout with the creator\'s own key stored on the platform)');
        // PH13 the address bar as proof
        if (!confirms && /\bvibe_pay\b/.test(f.raw) && /\bsuccess\b/.test(f.raw)) once('PH13', 'the page reads ?vibe_pay=success from the address bar as if it proved payment: anyone can type that. Call `await vibe.pay.confirm()` and show the thank-you only when paid is true');
    }

    // PH08 / PH09 / PH10: a local payment method needs the instruction block, its proof step, and only destinations the creator wrote
    const rail = app.some((f) => [...f.text.matchAll(new RegExp(RAIL_EXT.source, 'gi'))].some((m) => near(f.text, m.index, m[0].length, PAY_CTX, 80)));
    const hasBlock = /\bdata-pay-instructions\b/.test(all);
    if (rail && !hasBlock) once('PH08', 'the page offers a payment method it cannot run (Pix, UPI, QRIS, M-Pesa, bank transfer, ...) but has no payment-instructions block: add <section data-pay-instructions> with the method and the details the creator wrote, and a <p data-pay-proof> line telling the buyer to pay, then send the proof');
    if (hasBlock) {
        const proof = app.some((f) => [...f.raw.matchAll(/\bdata-pay-proof\b[^>]*>/g)].some((m) => f.raw.slice(m.index + m[0].length, m.index + m[0].length + 400).replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim().length >= 12));
        if (!proof) once('PH09', 'the payment instructions have no "pay, then send proof" step: add <p data-pay-proof> telling the buyer to pay first and then send the proof (a screenshot or receipt) to the shop, and say the order stays awaiting payment until the shop confirms it');
    }
    const known = alnum(knownText);
    for (const f of app) {
        for (const id of paymentIdentifiers(f.fold)) {
            if (!known.includes(id)) { once('PH10', 'a payment destination (account number, UPI id, Pix key, IBAN or similar) is written in the page but the creator never gave it: never invent or example one. Use only details the creator wrote in their request; if they gave none, say the shop will send its payment details after the order'); break; }
        }
    }
    return problems;
}

export const PAY_HONEST_RULES = `
## Payments the platform cannot run (honest payments)
The ONLY payment a page can really run is Stripe through vibe.pay (usd, eur, gbp, cad, aud, inr, on the creator's own Stripe account). Pix, UPI, QRIS, M-Pesa, GCash, bank transfer, and a card in any other currency cannot be run or confirmed by a page, so NEVER build a payment screen for them: no pop-up, no "processing" step, no "payment successful" or "payment received" message, no simulation, no QR code you draw or generate, no card, expiry or security-code input, and no payment SDK or key.
- Build instead a plain block of payment INSTRUCTIONS:
  <section data-pay-instructions><h2>How to pay</h2><p>Method: Pix</p><p data-pay-detail>Key: THE-DETAIL-THE-CREATOR-WROTE</p><p data-pay-proof>Pay first, then send the proof of payment (a screenshot or receipt) to the shop on WhatsApp. Your order stays "awaiting payment" until the shop confirms it.</p></section>
  Write all of it in the page's language. The "pay, then send proof" line (data-pay-proof) is required whenever the block exists. Offer a copy button for each detail with navigator.clipboard (catch failures and keep the text selectable).
- Use ONLY payment details the creator wrote in their request (an account number, a UPI id, a Pix key, an IBAN, a link they gave), exactly as written. NEVER invent, complete, guess or example one, not even a fake one. If the creator gave none, write "The shop will send its payment details after your order" and keep the proof step.
- An order made this way has the status "awaiting payment" and nothing in the page ever changes it to "paid": no timer, no random result, no button that marks it paid for the buyer. (A button on an owner-only screen where the shop owner records that money arrived is fine.)
- If the shop sends orders on WhatsApp with hooks.order.send, put the payment method in its optional payment text; the shop owner confirms receipt there.
- Stripe (vibe.pay) stays the right choice for a card in usd, eur, gbp, cad, aud or inr. After the buyer returns from Stripe NEVER trust the address bar: call \`var r = await vibe.pay.confirm();\` (it reads session_id from ?vibe_pay=success itself, waits a few seconds for Stripe, and resolves { paid, state, order }). Show the thank-you only when r.paid is true; state "pending" means "we are confirming your payment, this can take a moment"; "unknown" or "expired" means show nothing as paid. Catch its errors (a 404 means confirming is not available: say the shop will confirm the payment).
- Never claim more than is true: no "secure payment" badges, no "payment protected", no receipts you generated.
`;

export const withPayHonestRules = (rules, enabled) => (enabled ? `${rules}\n${PAY_HONEST_RULES}` : rules);
