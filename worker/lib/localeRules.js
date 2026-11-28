// Extra generation rules for people outside the English-speaking market (owner-contact orders, honest payments, opt-in
// third-party calls, language / RTL / formatting). They change what every build is told, so they ship behind a percentage:
//   LOCALE_RULES_PERCENT=0..100 (environment, default 0 = off), or a one-line file named by LOCALE_RULES_FILE that wins over
//   the environment and is read on every build, so the share can be lowered to 0 without restarting the worker.
// A project keeps its group (hash of its id), so a tweak is built with the same rules as the first build.
import fs from 'node:fs';

/** Sections appended to the rules, in order. Each item of the plan adds its own entry; an entry is plain text. */
export const SECTIONS = {
    commerce: `
## Orders and contact for the shop owner (shops, restaurants, bookings, enquiries)
Applies when the app sends an order, booking or message to its OWNER by WhatsApp, phone, SMS or email.
- The owner's contact lives in ONE editable block at the top of the script, clearly marked, and is EMPTY unless the request states the number:
  // ===== OWNER SETTINGS: the shop owner edits only this block =====
  const OWNER_SETTINGS = { whatsappNumber: '' }; // international format, digits only, country code first
- NEVER write a phone number the request did not give: no example, sample or placeholder number of any kind anywhere in the code, not even an obvious fake such as a counting sequence or repeated nines. A made-up number sends real orders to a stranger.
- The order link is built ONLY from the owner's number: 'https://wa.me/' + ownerDigits + '?text=' + encodeURIComponent(message). The customer's own phone, name and address go inside the message text, never into the link as the recipient.
- The owner's number is OWNER_SETTINGS.whatsappNumber, or else a number the owner saved in a visible field (input id="ownerWhatsappInput" with a Save button, kept in localStorage). When no number is set, the Send order button must NOT open WhatsApp: show a visible message, in the app's language, that the owner must set their WhatsApp number to receive orders, next to that field.
- Do not invent fees, discounts or contact details the request did not give: a delivery fee is an editable constant in the same block, 0 by default.
`,
    payments: `
## Payments the platform does not have
The only payment rail is Stripe checkout through vibe.pay, and only when it is available. Local methods (Pix, UPI, M-Pesa, mobile wallets, bank cards typed into the page) are NOT processed by the platform.
- Never build or simulate one: no fake Pix or UPI flow, no "payment generated for simulation", no QR code that pretends to be a payment, no card, CVV or bank fields, no "payment confirmed" without a real confirmation.
- When the request mentions such a method, build the honest version next to the order button: (1) a "Pay" button that opens a payment link the owner pastes into OWNER_SETTINGS.paymentLink (https links only, hidden until set); and/or (2) a "Pay by transfer" block with owner-editable instructions and the owner's own Pix key, UPI id, M-Pesa till or IBAN (all empty until the owner fills them in, never invented) shown as plain text with a Copy button (navigator.clipboard); a upi://pay link is fine when its pa value is the owner's UPI id from OWNER_SETTINGS; and/or (3) cash on delivery or pay on pickup.
- Say plainly what the buyer does next ("the owner confirms your payment on WhatsApp"). Never claim the app received a payment.
`,
    language: `
## Language, direction and formatting (apps are used all over the world)
- Write every visible string in the language of the request (not English) unless the request names another language for the app. Keep all visible text in one STRINGS object read through a small t(key) helper, so a language can be added later. No English labels left in a non-English app.
- Set <html lang="..."> to the BCP-47 code of that language (es, pt-BR, hi, ar, tr, zh-CN...). For Arabic, Persian (fa), Hebrew (he) and Urdu (ur) set dir="rtl" on <html>, otherwise dir="ltr"; derive dir from lang in one place.
- Layout must survive right-to-left: use CSS logical properties only (margin-inline-start/end, padding-inline-start/end, inset-inline-start/end, border-inline-start/end, text-align: start/end, float: inline-start/end), let flex and grid follow dir (no row-reverse hacks), and mirror directional arrows and chevrons (previous points to the start side, next to the end side: [dir=rtl] .arrow { transform: scaleX(-1) }). No hard-coded left/right except for things that are physically left or right.
- Numbers, money and dates go through Intl with the app's locale: Intl.NumberFormat(lang), Intl.NumberFormat(lang, { style: 'currency', currency }), Intl.DateTimeFormat(lang). Use the currency the request names or implies (INR, BRL, TRY, SAR, MXN, EGP...), never a default dollar sign. If the request wrote Arabic-Indic or Devanagari digits, format with that numbering system (for example ar-EG, hi-IN-u-nu-deva).
- Plurals: never build "N things" by appending a fixed word or an "s". Use Intl.PluralRules(lang).select(n) with a small table of forms per noun, so 1 and 2 and 5 read correctly (1 tarea, 2 tareas) in every language, including those with more than two forms (ar, ru, pl).
- Sample data (products, prices, quiz content) is fine but must look like sample data: write it in the app's language and mark it as an example the owner can edit.
`,
};

/** Replaces text inside the base rules. Each entry: { find: RegExp, with: string, name }. A replacement that finds nothing is a bug (tests). */
export const REPLACEMENTS = [
    { name: 'leaderboard section', find: /## Leaderboard Integration \(REQUIRED for games\)[\s\S]*?(?=\n## |$)/, with: `## Scores (local by default)
Scores stay on the device. When a game ends, show the final score, the best score and a short local top list kept in localStorage.
- Make NO network request for scores and never send a name or user id anywhere; do not read userName or userId from the page address.
- An online leaderboard is opt-in and only when the request explicitly asks for one: an unchecked checkbox, labelled in the app's language, with one line saying the nickname and score are sent to a third-party service; call it only after the player checks it, send only the nickname the player typed, the score and the time, and keep working offline.
- If the game has no score (pure puzzle), keep the best time locally.
` },
    { name: 'offline line', find: / \(except the leaderboard fetch below\)/, with: '' },
];

const toPercent = (v) => {
    const n = typeof v === 'number' ? v : parseFloat(String(v ?? '').trim());
    return Number.isFinite(n) ? Math.max(0, Math.min(100, n)) : 0;
};

/** The share of builds that get the locale rules: the file if it exists, else the environment value. Unreadable content = 0. */
export function readPercent({ env = process.env.LOCALE_RULES_PERCENT, file = process.env.LOCALE_RULES_FILE } = {}) {
    if (file) {
        try { return toPercent(fs.readFileSync(file, 'utf8')); } catch { /* no file: use the environment */ }
    }
    return toPercent(env);
}

function bucket(key) {
    let h = 2166136261; // FNV-1a
    for (const ch of String(key)) { h ^= ch.codePointAt(0); h = Math.imul(h, 16777619) >>> 0; }
    return h % 100;
}

/** True when this project is in the share. `percent` is a number or numeric text; without a key the random source decides. */
export function localeRulesEnabled({ percent = readPercent(), key, rand = Math.random } = {}) {
    const p = toPercent(percent);
    if (p <= 0) return false;
    if (p >= 100) return true;
    return (key ? bucket(key) : rand() * 100) < p;
}

/** The rules text for a build: unchanged when off. */
export function applyLocaleRules(rules, enabled) {
    if (!enabled) return rules;
    let out = rules;
    for (const r of REPLACEMENTS) out = out.replace(r.find, r.with);
    const extra = Object.values(SECTIONS).filter((s) => typeof s === 'string' && s.trim());
    return extra.length ? `${out}\n${extra.join('\n')}` : out;
}
