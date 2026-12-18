// The words of the notifications. APPROVED by the owner on 2026-12-16 (answer 88): APPROVED_WORDING_HASH below is the fingerprint of exactly
// this English text. A real send is refused when the text no longer matches it (or NEXT_STEPS_WORDING_OK, if set), so changing a word needs a
// new approval: edit the text, show the owner, then update APPROVED_WORDING_HASH (`node scripts/next-step-notify.mjs --wording` prints it).
//
// Languages: the notice is written in the person's app language with the Android app's own strings (strings.json, generated from the app's
// resources by scripts/gen-next-step-strings.mjs: 74 languages, the same words the app shows in its notice and chips). English is the fallback.
// Android builds its own notice from those strings (the push is data only); the email uses the same strings plus the app's name.
//
// Rules for every line: short, about the person's own app, plain words, no vendor names, no promise about earnings, store approval or results.
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';

const STRINGS = JSON.parse(readFileSync(new URL('./strings.json', import.meta.url), 'utf8')).langs;
export const LANGS = Object.freeze(Object.keys(STRINGS));

export const APPROVED_WORDING_HASH = '539099b983ba8454'; // owner approval 2026-12-16 (answer 88)

/** The English text (also the fallback for any string a language lacks). `{app}` is the app's name, `{n}` the number of ideas. */
export const WORDING = Object.freeze({
    pushTitle: 'Ideas for your app',
    pushBody: (n) => (n === 1 ? 'One idea for what to add next. Tap to see it.' : `${n} ideas for what to add next. Tap to see them.`),
    emailSubject: (app) => `Ideas for your app: ${app}`,
    emailButton: 'Open',
    footerWhy: 'Occasional ideas for what to add to an app you made',
    footerStopProject: 'Stop for this app',
    footerStopAll: 'Stop all',
});

/** Short fingerprint of every English word above (functions with sample arguments), for the approval check. */
export function wordingHash() {
    const sample = (k, v) => (typeof v !== 'function' ? v : k === 'emailSubject' ? v('Habit Tracker') : `${v(1)}|${v(3)}`);
    const parts = Object.entries(WORDING).map(([k, v]) => `${k}=${sample(k, v)}`);
    return createHash('sha256').update(parts.join('\n')).digest('hex').slice(0, 16);
}

/** A language tag the strings cover, or 'en'. Accepts what the app sends (`pt`, `zh-TW`, `in`, `iw`, `pt-BR`, ...). */
export function langOf(raw) {
    if (typeof raw !== 'string' || !raw.trim()) return 'en';
    const t = raw.trim();
    if (STRINGS[t]) return t;
    const [p, r = ''] = t.toLowerCase().split(/[-_]/);
    const alias = { in: 'id', iw: 'he', no: 'nb', fil: 'tl' }[p] || p;
    if (alias === 'zh') return /^(tw|hant)$/.test(r) ? 'zh-TW' : r === 'hk' || r === 'mo' ? 'zh-HK' : 'zh';
    return STRINGS[alias] ? alias : 'en';
}

const pick = (lang, key) => STRINGS[langOf(lang)]?.[key] || STRINGS.en[key];

/** The app's name as it may appear in a subject line: one line, no links, at most 40 characters. Unknown -> null. */
export function cleanAppName(title) {
    if (typeof title !== 'string') return null;
    let s = title.replace(/[\u0000-\u001f\u007f<>]/g, ' ').replace(/https?:\/\/\S+|www\.\S+/gi, ' ').replace(/\s+/g, ' ').trim();
    if (!s) return null;
    if ([...s].length > 40) s = `${[...s].slice(0, 39).join('').trim()}…`;
    return s;
}

/** What the notice says in `lang`: title, body, the idea lines, the buttons. Ideas are closed-list items ({ id, label }). */
export function noticeText({ lang = 'en', n = 1 } = {}) {
    const body = n === 1 ? pick(lang, 'nsug_notice_body_one') : pick(lang, 'nsug_notice_body_many').replace(/%1\$d|%d/g, String(n));
    return { title: pick(lang, 'nsug_notice_title'), body, open: pick(lang, 'open'), why: pick(lang, 'nsug_channel_desc'), stopApp: pick(lang, 'nsug_action_stop_app'), stopAll: pick(lang, 'nsug_action_stop_all') };
}

export const ideaText = (lang, idea) => STRINGS[langOf(lang)]?.ideas?.[idea.id] || STRINGS.en.ideas?.[idea.id] || idea.label;

const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const RTL = new Set(['ar', 'fa', 'he', 'ur']);

/** @returns {{subject, text, html, lang}} in the person's app language, about their app by name. */
export function buildEmail({ ideas, openUrl, stopProjectUrl, stopAllUrl, postalAddress, lang = 'en', appName = null }) {
    const L = langOf(lang);
    const t = noticeText({ lang: L, n: ideas.length });
    const app = cleanAppName(appName);
    const subject = app ? `${t.title}: ${app}` : t.title;
    const lines = ideas.map((i) => ideaText(L, i));
    const text = [
        ...(app ? [app, ''] : []), t.body, '', ...lines.map((l) => `- ${l}`), '', `${t.open}: ${openUrl}`, '',
        '--', t.why, `${t.stopApp}: ${stopProjectUrl}`, `${t.stopAll}: ${stopAllUrl}`, postalAddress, '',
    ].join('\n');
    const dir = RTL.has(L) ? 'rtl' : 'ltr';
    const html = `<div dir="${dir}" lang="${esc(L)}" style="font-family:system-ui,sans-serif;max-width:480px;margin:0 auto;padding:24px;color:#111827">`
        + (app ? `<p style="margin:0 0 8px;font-size:18px;font-weight:600">${esc(app)}</p>` : '')
        + `<p style="margin:0 0 12px">${esc(t.body)}</p>`
        + `<ul style="margin:0 0 20px;padding-inline-start:20px">${lines.map((l) => `<li style="margin:4px 0">${esc(l)}</li>`).join('')}</ul>`
        + `<a href="${esc(openUrl)}" style="display:inline-block;background:#6366f1;color:#fff;padding:12px 24px;border-radius:8px;text-decoration:none;font-weight:600">${esc(t.open)}</a>`
        + `<p style="margin-top:28px;font-size:12px;line-height:1.5;color:#6b7280">${esc(t.why)}<br>`
        + `<a href="${esc(stopProjectUrl)}">${esc(t.stopApp)}</a> &middot; <a href="${esc(stopAllUrl)}">${esc(t.stopAll)}</a><br>${esc(postalAddress)}</p></div>`;
    return { subject, text, html, lang: L };
}
