// The "submit" access level in generated apps: customers send orders, bookings and contact messages to the person who made the app
// WITHOUT signing in. They type a name and a contact (email or phone); the platform proxy checks both and runs the spam guards (a hidden
// honeypot field, a minimum time after the form is shown, rate limits, duplicate sends) on the server. Nobody but the maker reads the rows:
// in the VibeBuild dashboard, or in the app after signing in as the maker. A visitor reads back only the row they sent, with its receipt.
// Off unless SUBMIT_ENABLED is exactly "true" (the proxy has a switch of its own and refuses the level without it). A request that asks
// for customer accounts in its own words keeps sign-in (the "inbox" level).
import { submitOn } from './sdkflags.js';
import { noticeLanguage } from './devicenotice.js';

export { submitOn };

/** Shown next to the button that sends into a submit table. */
export const SUBMIT_SEND_NOTICE = 'What you send here can be seen by the person who made this app.';

// The same notice in the 12 VibeBuild languages (web/src/i18n/locales.ts). Written by hand without native review, like the notices in
// lib/devicenotice.js. The app shows the one for its own language; the check accepts any of them.
export const SUBMIT_SEND_NOTICES = Object.freeze({
    en: SUBMIT_SEND_NOTICE,
    es: 'Lo que envíes aquí lo puede ver la persona que creó esta app.',
    fr: "Ce que vous envoyez ici peut être vu par la personne qui a créé cette application.",
    de: 'Was du hier sendest, kann die Person sehen, die diese App erstellt hat.',
    ja: 'ここで送信した内容は、このアプリを作った人が見ることができます。',
    zh: '你在这里发送的内容，制作这个应用的人可以看到。',
    'zh-TW': '你在這裡送出的內容，製作這個應用程式的人可以看到。',
    'zh-HK': '你在這裡傳送的內容，製作這個應用程式的人可以看到。',
    ko: '여기에서 보내는 내용은 이 앱을 만든 사람이 볼 수 있습니다.',
    pt: 'O que você enviar aqui pode ser visto pela pessoa que criou este app.',
    it: 'Ciò che invii qui può essere visto dalla persona che ha creato questa app.',
    hi: 'आप यहाँ जो भेजते हैं, उसे इस ऐप को बनाने वाला व्यक्ति देख सकता है।',
});

// Characters that exist only in Traditional (or only in Simplified) Chinese, and words only Hong Kong writing uses.
const TRAD = /[這們個說時會來對過還應體點電發開關問號學實樣讓請給買賣訂單網頁預約顧客餐廳飲]/gu;
const SIMP = /[这们个说时会来对过还应体点电发开关问号学实样让请给买卖订单网页预约顾客餐厅饮]/gu;
const HK = /[嘅喺咗係唔佢哋冇]|香港|港幣/u;

/** The notice language for a request: one of the 12 keys of SUBMIT_SEND_NOTICES, English when unclear. */
export function submitNoticeLanguage(words) {
    const s = typeof words === 'string' ? words.slice(0, 4000) : '';
    const lang = noticeLanguage(s);
    if (lang === 'zh') {
        const trad = (s.match(TRAD) || []).length;
        if (trad > (s.match(SIMP) || []).length || HK.test(s)) return HK.test(s) ? 'zh-HK' : 'zh-TW';
        return 'zh';
    }
    return Object.hasOwn(SUBMIT_SEND_NOTICES, lang) ? lang : 'en';
}

/** The app shows one of the translations (any language counts: the check does not know the request). */
export const hasSubmitNotice = (code) => Object.values(SUBMIT_SEND_NOTICES).some((n) => code.includes(n));
const NOTICE_LIST = Object.entries(SUBMIT_SEND_NOTICES).map(([k, v]) => `${k}: "${v}"`).join('; ');
export const HONEYPOT_FIELD = 'vb_hp';
export const submitTableNames = (spec) => Object.entries(spec?.tables || {}).filter(([, t]) => t?.access === 'submit').map(([n]) => n);

export const SUBMIT_REFERENCE_SCHEMA = '{"version":1,"tables":{"orders":{"access":"submit","columns":{"name":{"type":"text","required":true},"contact":{"type":"text","required":true},"items":{"type":"text","required":true},"pickup":{"type":"text"},"note":{"type":"text"}}}}}';
export const SUBMIT_REFERENCE_HTML = `<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>Corner Café</title>
<style>body{font-family:system-ui,sans-serif;margin:0;padding:16px}label{display:block;margin:8px 0}.hp{position:absolute;left:-9999px;width:1px;height:1px;overflow:hidden}</style>
<script src="vibe.js"></script></head>
<body>
<h1>Corner Café</h1>
<ul id="menu"></ul>
<form id="order" data-vibe-form>
  <label>Your name <input name="name" autocomplete="name" maxlength="80" required></label>
  <label>Phone or email <input name="contact" autocomplete="email" maxlength="120" required></label>
  <label>Pickup time <input name="pickup" type="time"></label>
  <label>Note <textarea name="note" maxlength="500"></textarea></label>
  <div class="hp" aria-hidden="true"><label>Leave this empty <input name="vb_hp" tabindex="-1" autocomplete="off"></label></div>
  <p>What you send here can be seen by the person who made this app.</p>
  <button type="submit">Send order</button>
</form>
<p id="status" role="status"></p>
<script>
var $ = function (id) { return document.getElementById(id); };
var MENU = [{ item: 'Latte', price: 3.5 }, { item: 'Croissant', price: 2.5 }];
var cart = {};
MENU.forEach(function (m) {
  var li = document.createElement('li'); var b = document.createElement('button'); b.type = 'button';
  b.textContent = 'Add ' + m.item + ' (' + m.price.toFixed(2) + ')';
  b.onclick = function () { cart[m.item] = (cart[m.item] || 0) + 1; $('status').textContent = m.item + ' x' + cart[m.item]; };
  li.appendChild(b); $('menu').appendChild(li);
});
var SAY = { name_invalid: 'Please type your name.', contact_invalid: 'Please type a phone number or an email address we can reach you on.', too_fast: 'One moment, then press send again.', duplicate: 'This order was already sent.', too_many_submits: 'Too many orders from here. Try again later.', app_submit_limit: 'The shop cannot take more orders today.', text_too_long: 'Something you typed is too long.' };
$('order').onsubmit = function (ev) {
  ev.preventDefault();
  var f = ev.target; var items = Object.keys(cart).map(function (k) { return cart[k] + ' x ' + k; }).join(', ');
  if (!items) { $('status').textContent = 'Add something to your order first.'; return; }
  var btn = f.querySelector('button[type=submit]'); btn.disabled = true; $('status').textContent = 'Sending...';
  vibe.db.from('orders').submit({ name: f.name.value, contact: f.contact.value, items: items, pickup: f.pickup.value, note: f.note.value })
    .then(function (r) {
      localStorage.setItem('last_order_receipt', r.receipt);
      cart = {}; f.reset(); $('status').textContent = 'Order sent. Thank you!';
    })
    .catch(function (e) { $('status').textContent = SAY[e && e.code] || (e && e.status === 0 ? 'You are offline.' : 'Something went wrong, try again.'); })
    .then(function () { btn.disabled = false; });
};
</script></body></html>`;

/** Added to the platform rules (lib/vibe.js) when the level is on. */
export const VIBE_SUBMIT_RULE = `
- Access level "submit" (only for a NEW table that holds what customers send to the person who made the app WITHOUT signing in: orders, bookings, contact messages): visitors never sign in to send, and never see any row. Send with vibe.db.from("t").submit({ name, contact, ...fields }) (not insert); it resolves { id, created_at, receipt } and vibe.db.from("t").receipt(receipt) reads that one row back. The table must have text columns "name" and "contact"; the server requires a name (1-80 characters) and a contact that is an email address or a phone number, and refuses a send with err.code name_invalid, contact_invalid, too_fast, duplicate, too_many_submits, app_submit_limit, text_too_long or row_too_large: show each as a short message in the app's language. The form has the attribute data-vibe-form and a hidden field <input name="${HONEYPOT_FIELD}" tabindex="-1" autocomplete="off"> inside an element moved off-screen with CSS (never type="hidden", never display:none) and aria-hidden="true". Next to the send button show exactly this notice, in the language of the app's visible words (English when that is none of these): ${NOTICE_LIST}.`;

/** The access rule of a customer-facing order, booking or contact request (no customer accounts asked for). */
export const submitAccessRule = (lang = 'en') => `- Access: what customers send to the person who made the app (orders, bookings, contact messages) goes in a NEW table with access "submit". Customers NEVER sign in: there is no sign-in screen, no sign-in button and no account for them. The table has text columns "name" and "contact" (required) plus the fields the request needs. The form asks for the customer's name and "Phone or email" (one field), has the attribute data-vibe-form, and has a hidden honeypot field <input name="${HONEYPOT_FIELD}" tabindex="-1" autocomplete="off"> inside an element moved off-screen with CSS (position:absolute;left:-9999px; never type="hidden", never display:none) with aria-hidden="true". Send with vibe.db.from("orders").submit({ name, contact, ...fields }), NEVER insert. Show what each refusal means, in the app's language: name_invalid, contact_invalid (ask for a phone number or an email address), too_fast (wait a moment and press send again), duplicate (already sent), too_many_submits and app_submit_limit (try again later), text_too_long. Disable the send button while sending. After a send, say only that it was sent; keep the receipt it returns in localStorage if the app shows "your last order". NEVER build an "all orders" screen for visitors: nobody but the maker can read the table. NEVER say the maker was notified, will reply or will deliver anything. Next to the send button show exactly this notice: "${SUBMIT_SEND_NOTICES[lang] || SUBMIT_SEND_NOTICE}" The maker reads every row in the VibeBuild dashboard (the contact is marked "not verified" there). Only if the request asks for the owner to see orders inside the app: add a small "Owner" link that signs in with vibe.auth (the emailed code) and shows the rows only when vibe.auth.isMaker() is true, labelling each contact "(not verified)". A table people send without signing in may not have columns for passwords, card numbers, government id numbers or health records. Menus, products and times are written in the code (or a "maker_write" table if the maker edits them).`;

/** For a WhatsApp shop that also stores its orders: the send and the WhatsApp link in one click, with nothing awaited before the link. */
export const SUBMIT_WHATSAPP_RULE = '- With a WhatsApp order link as well: in the one click, open the WhatsApp link first (window.open or a normal link, before anything is awaited, so the browser does not block it) and call submit() in the same click without waiting for it; the order is then kept for the maker even when WhatsApp is never sent.';

export function submitRequiredRules({ whatsapp = false, lang = 'en' } = {}) {
    return `
## THIS REQUEST TAKES ORDERS, BOOKINGS OR MESSAGES FROM CUSTOMERS (mandatory, overrides "WHEN NOT TO" above)
Customers send something to the person who made the app, without signing in. localStorage cannot do that: it keeps data on one phone only. Build it on vibe.db with a "submit" table. The platform and its limits are real: no server code to write, no keys.
- index.html loads <script src="vibe.js"></script>. Write vibe.schema.json with the submit table (and only the tables the app uses). Table names, column names and their types must be exactly what the code uses.
${submitAccessRule(lang)}
${whatsapp ? `${SUBMIT_WHATSAPP_RULE}\n` : ''}- The whole app (menu, products, times, the form) shows at once to everyone who opens the link. Never open the app on a sign-in screen.
- Catch every call and show friendly states (sending, sent, offline, the refusals above).
- Write every visible word in the language of the request.
Reference app that passes the platform checks (a café order form; copy its structure and calls; change the table, the fields, the screens and the language to fit the request, and build the full app the request describes, not this sample):
<file path="index.html">
${SUBMIT_REFERENCE_HTML}
</file>
<file path="vibe.schema.json">
${SUBMIT_REFERENCE_SCHEMA}
</file>`;
}

export const SUBMIT_TURN_RULE = '- THIS REQUEST TAKES ORDERS, BOOKINGS OR MESSAGES FROM CUSTOMERS: follow "THIS REQUEST TAKES ORDERS, BOOKINGS OR MESSAGES FROM CUSTOMERS" in the project rules (a "submit" table in vibe.schema.json, sent with vibe.db.from(...).submit(...), no sign-in for customers). A version that keeps orders only in localStorage, or asks customers to sign in, does not do what was asked.';

export const NO_SUBMIT_PROBLEM = 'the request takes orders, bookings or messages from customers who do not sign in, but no table uses access "submit". Put what customers send in a NEW table with access "submit" (text columns "name" and "contact"), send it with vibe.db.from(...).submit(...), and remove sign-in for customers';
export const SUBMIT_INSERT_PROBLEM = (t) => `table "${t}" has access "submit": send rows with vibe.db.from("${t}").submit({ name, contact, ... }), never insert (insert needs a signed-in maker)`;
export const SUBMIT_LIST_PROBLEM = (t) => `the app reads table "${t}" (access "submit"), which only the person who made the app can read: remove that list, or show it only after sign-in when vibe.auth.isMaker() is true`;
export const SUBMIT_FIELDS_PROBLEM = (t) => `vibe.db.from("${t}").submit(...) must send "name" and "contact" (the customer's name, and their phone number or email address)`;
export const HONEYPOT_MISSING_PROBLEM = `the form that sends into a "submit" table has no hidden honeypot field: add <input name="${HONEYPOT_FIELD}" tabindex="-1" autocomplete="off"> inside an element moved off-screen with CSS and aria-hidden="true" (never type="hidden", never display:none)`;
export const SUBMIT_NOTICE_PROBLEM = `the app has a table with access "submit" but never shows the notice next to the button that sends into it. Show exactly this sentence, in the language of the app's visible words (English when that is none of these): ${NOTICE_LIST}`;
