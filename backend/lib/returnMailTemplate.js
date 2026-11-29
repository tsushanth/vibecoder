// The one-way "return" update email: a neutral PLACEHOLDER template, not marketing copy. The wording below is a stand-in the owner
// must replace and approve before anything is sent: the subject starts with [PLACEHOLDER], sending is refused while it does, and a
// send also needs the approved fingerprint (templateFingerprint) in the environment, so the text that goes out is exactly the text
// that was approved.
//
// Rules the code enforces: ASCII only; no text a user typed (no app name, no prompt): only the campaign's fixed lines and, for the
// visits message, a whole number; every link must be https with no characters that could break out of an attribute; no reply is asked
// for; the signed unsubscribe link and the postal address are always in the footer.
import { createHash } from 'node:crypto';
import { RETURN_CAMPAIGNS } from './appEvents.js';

export const POSTAL_ADDRESS = 'Kreative Koala Solutions LLC, 5900 Balcones Dr, Ste 100, Austin TX 78731';

// {visits} is the only placeholder, and only the visits campaign has it.
export const TEMPLATES = Object.freeze({
    lapsed_visits: Object.freeze({
        subject: '[PLACEHOLDER] An update on your VibeBuild app',
        lines: Object.freeze(['[PLACEHOLDER WORDING: the owner must approve the text before any send.]', 'Your app has {visits} on its page.']),
        cta: 'Open your app',
    }),
    lapsed_edit: Object.freeze({
        subject: '[PLACEHOLDER] An update on your VibeBuild app',
        lines: Object.freeze(['[PLACEHOLDER WORDING: the owner must approve the text before any send.]', 'You can open your app and change it whenever you like.']),
        cta: 'Open your app',
    }),
});

const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const SAFE_LINK = /^https:\/\/[A-Za-z0-9._~:/?#@!$&'()*+,;=%-]+$/; // no quote, angle bracket, space or backslash

function checkLink(url) {
    if (typeof url !== 'string' || !SAFE_LINK.test(url) || url.length > 1000) throw new Error('return mail: unsafe link');
    return url;
}

/** @returns {{ subject: string, text: string, html: string }} */
export function renderReturnMail({ campaign, visits, links, templates = TEMPLATES }) {
    if (!RETURN_CAMPAIGNS.includes(campaign) || !Object.prototype.hasOwnProperty.call(templates, campaign)) throw new Error('return mail: unknown campaign');
    const tpl = templates[campaign];
    if (/[^\x20-\x7e\n\r\t]/.test(wording(tpl))) throw new Error('return mail: the wording must be ASCII only');
    const open = checkLink(links?.open);
    const unsubscribe = checkLink(links?.unsubscribe);
    const needsVisits = tpl.lines.some((l) => l.includes('{visits}'));
    if (needsVisits && !(Number.isInteger(visits) && visits > 0)) throw new Error('return mail: the visits message needs a positive whole number of visits');
    const lines = tpl.lines.map((l) => l.replace('{visits}', needsVisits ? `${visits} ${visits === 1 ? 'visit' : 'visits'}` : ''));

    const text = [
        ...lines, '', `${tpl.cta}: ${open}`, '',
        '--',
        'You are receiving this update because you have a VibeBuild account.',
        `Unsubscribe: ${unsubscribe}`,
        POSTAL_ADDRESS, '',
    ].join('\n');
    const html = `<!doctype html><html><body style="font-family:Arial,Helvetica,sans-serif;color:#111;line-height:1.5">` +
        lines.map((l) => `<p>${esc(l)}</p>`).join('') +
        `<p><a href="${esc(open)}">${esc(tpl.cta)}</a></p>` +
        `<p style="color:#64748b;font-size:12px">You are receiving this update because you have a VibeBuild account.<br>` +
        `<a href="${esc(unsubscribe)}">Unsubscribe</a><br>${esc(POSTAL_ADDRESS)}</p></body></html>`;
    return { subject: tpl.subject, text, html };
}

const SAMPLE_LINKS = { open: 'https://example.test/open', unsubscribe: 'https://example.test/unsubscribe' };

/** Hash of what each campaign renders for fixed sample inputs (subject, text and html), so any change to the words or the layout changes it. */
export function templateFingerprint(templates = TEMPLATES) {
    const h = createHash('sha256');
    for (const campaign of RETURN_CAMPAIGNS) {
        const m = renderReturnMail({ campaign, visits: 2, links: SAMPLE_LINKS, templates });
        h.update(`${campaign}\n${m.subject}\n${m.text}\n${m.html}\n`);
    }
    return h.digest('hex');
}

const wording = (t) => [t.subject, ...(t.lines || []), t.cta].map(String).join('\n');

/**
 * True while any wording still reads as the placeholder. Everything is looked at together (subject, every line, the call to action), so
 * a marker split over two lines still counts; after Unicode compatibility folding (fullwidth brackets become ASCII) all but letters and
 * digits are dropped, so spaces, non-breaking and zero-width characters, hyphens and case do not hide it. Any character that is still
 * not ASCII (a lookalike letter from another alphabet) also counts as a placeholder: wording that cannot be proven plain is not approvable.
 */
export function templateIsPlaceholder(templates = TEMPLATES) {
    return Object.values(templates).some((t) => {
        const folded = wording(t).normalize('NFKC');
        return /[^\x20-\x7e\n\r\t]/.test(folded) || folded.toLowerCase().replace(/[^a-z0-9]/g, '').includes('placeholder');
    });
}
