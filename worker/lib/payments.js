// The platform has one payment rail (Stripe checkout through vibe.pay). Local methods (Pix, UPI, M-Pesa, cards typed into the page) are
// not processed, and the pilot's pt-BR shop shipped a fake Pix modal ("generated for simulation"). Showing the owner's own Pix key / UPI id
// as copyable text, a payment-link button, and a pay-by-transfer block are honest; simulating or collecting card details is not.
const SIMULATION = /simula[cç]|simulat(?:ed|ion|or)|simülasyon|\bfake\b.{0,20}(?:pay|pix|upi|checkout)|(?:pay|pix|upi|checkout).{0,40}\b(?:demo|mock|placeholder)\b|integre com seu processador|replace with (?:a )?real (?:payment|pix|upi)/i;
const QR_PAYMENT = /(?:qr)[^<>]{0,80}(?:pix|upi|pay|pag)|(?:pix|upi|pay|pag)[^<>]{0,80}\bqr\b/i;
const CARD_FIELD = /<input\b[^>]*(?:autocomplete\s*=\s*["']?cc-|\b(?:name|id)\s*=\s*["']?(?:card[-_ ]?(?:number|no|num)|cc[-_]?(?:num|number)|cvv|cvc|card[-_]?expiry|expiry|iban)\b)/i;
const UPI_LITERAL = /upi:\/\/pay\?[^'"`]*\bpa=(?!\s*['"`]?\s*\+)[A-Za-z0-9._-]+@[A-Za-z0-9]+/i;

export function paymentAdvisories(files, { prompt = '' } = {}) {
    const text = Object.entries(files).filter(([p]) => /\.(html?|js|mjs)$/i.test(p)).map(([, c]) => String(c)).join('\n');
    const out = [];
    if (SIMULATION.test(text) || (QR_PAYMENT.test(text) && /draw|canvas|generate|gerar|qrcode/i.test(text) && /pix|upi/i.test(text))) {
        out.push('The app imitates a payment method the platform does not have (a simulated Pix/UPI/QR payment). Remove it. Offer instead: a payment-link button that opens a link the owner pastes into OWNER_SETTINGS.paymentLink, or a "pay by transfer" block showing the owner\'s own account details (empty until the owner fills them in) as plain text with a Copy button, or cash on delivery.');
    }
    if (CARD_FIELD.test(text)) out.push('The page asks for card or bank details. Remove those fields: only the Stripe checkout page may collect payment details.');
    if (UPI_LITERAL.test(text)) out.push('A upi:// link contains a literal UPI id that the request did not give. Build it from the owner\'s UPI id in OWNER_SETTINGS (empty until set) instead of a made-up one.');
    return out;
}
