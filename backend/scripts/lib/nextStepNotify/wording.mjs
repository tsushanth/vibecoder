// The words of the notifications. DRAFT: nothing here is approved by the owner. A real send is refused until NEXT_STEPS_WORDING_OK holds the
// hash of exactly this text (`node scripts/next-step-notify.mjs --wording` prints it), so changing a word needs a new approval.
// The same text is in docs/next-steps-notifications.md for the owner to read.
//
// Rules for every line: plain words, say what it is, no vendor names, no promise about earnings, store approval or results.
import { createHash } from 'node:crypto';

export const WORDING = Object.freeze({
    // Android shows these in the person's own language from its app strings (the push is data only); this English text is what an iPhone shows.
    pushTitle: 'Ideas for your app',
    pushBody: (n) => (n === 1 ? '1 idea for what to add next. Tap to see it.' : `${n} ideas for what to add next. Tap to see them.`),
    emailSubject: 'Ideas for what to add to your app',
    emailIntro: (n) => (n === 1 ? 'Here is one thing you could add to your VibeBuild app next:' : `Here are ${n} things you could add to your VibeBuild app next:`),
    emailButton: 'Open your app',
    emailOutro: 'Tap an idea in the app and VibeBuild will make the change for you.',
    footerWhy: 'You get this because you made an app on VibeBuild.',
    footerStopProject: 'Stop these for this app',
    footerStopAll: 'Unsubscribe from all of them',
});

/** Short fingerprint of every word above (functions are included with sample arguments), for the approval check. */
export function wordingHash() {
    const parts = Object.entries(WORDING).map(([k, v]) => `${k}=${typeof v === 'function' ? `${v(1)}|${v(3)}` : v}`);
    return createHash('sha256').update(parts.join('\n')).digest('hex').slice(0, 16);
}

const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

/** @returns {{subject, text, html}} Ideas are the closed-list labels in English ({ label }). */
export function buildEmail({ ideas, openUrl, stopProjectUrl, stopAllUrl, postalAddress }) {
    const n = ideas.length;
    const text = [
        WORDING.emailIntro(n), '', ...ideas.map((i) => `- ${i.label}`), '', WORDING.emailOutro, '', `${WORDING.emailButton}: ${openUrl}`, '',
        '--', `${WORDING.footerWhy}`, `${WORDING.footerStopProject}: ${stopProjectUrl}`, `${WORDING.footerStopAll}: ${stopAllUrl}`, postalAddress, '',
    ].join('\n');
    const html = `<div style="font-family:system-ui,sans-serif;max-width:480px;margin:0 auto;padding:24px;color:#111827">`
        + `<p style="margin:0 0 12px">${esc(WORDING.emailIntro(n))}</p>`
        + `<ul style="margin:0 0 16px;padding-left:20px">${ideas.map((i) => `<li style="margin:4px 0">${esc(i.label)}</li>`).join('')}</ul>`
        + `<p style="margin:0 0 20px;color:#4b5563">${esc(WORDING.emailOutro)}</p>`
        + `<a href="${esc(openUrl)}" style="display:inline-block;background:#6366f1;color:#fff;padding:12px 24px;border-radius:8px;text-decoration:none;font-weight:600">${esc(WORDING.emailButton)}</a>`
        + `<p style="margin-top:28px;font-size:12px;line-height:1.5;color:#6b7280">${esc(WORDING.footerWhy)}<br>`
        + `<a href="${esc(stopProjectUrl)}">${esc(WORDING.footerStopProject)}</a> &middot; <a href="${esc(stopAllUrl)}">${esc(WORDING.footerStopAll)}</a><br>${esc(postalAddress)}</p></div>`;
    return { subject: WORDING.emailSubject, text, html };
}
