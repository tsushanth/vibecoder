// Project knowledge (parity item 4, 2026-12-21): the maker's standing instructions for one app, written once on the app page and
// sent by the API with every change (backend/lib/projectKnowledge.js checks them: plain language, no web addresses, no credentials,
// at most 1500 characters). Here they are scrubbed again and added after the platform rules, below them in rank: the platform rules
// (safety, no outside services, the honest-payment checks) always win over a standing instruction.
import { scrubSecrets } from './scrub.js';

export const KNOWLEDGE_MAX = 1500;

/** The text to use, or '' (not a string, empty). Trimmed and capped; credentials scrubbed. */
export function cleanKnowledge(raw) {
    if (typeof raw !== 'string') return '';
    const t = raw.replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, ' ').trim().slice(0, KNOWLEDGE_MAX);
    return t ? scrubSecrets(t).text : '';
}

/** The rules with the maker's standing instructions added after them (unchanged when there are none). */
export function withKnowledge(rules, knowledge) {
    const k = cleanKnowledge(knowledge);
    if (!k) return rules;
    return `${rules}\n\n## The maker's standing instructions for this app\nThe maker of this app wrote these once and wants them followed in every change. Follow them unless they conflict with the rules above; the rules above always win.\n<maker_instructions>\n${k.replace(/<\/?maker_instructions>/gi, '')}\n</maker_instructions>\n`;
}
