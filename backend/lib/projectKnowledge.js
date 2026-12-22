// Project knowledge (parity item 4, 2026-12-21): standing instructions the maker writes once for one app ("use British spelling",
// "the shop is called Fern & Co", "keep the green theme"). Stored on projects.knowledge (nullable text) and sent to the worker with
// every change, which adds it to that change's rules. It is the maker's own words, so it gets the same checks as an edited outline:
// plain language, no web addresses, no credentials, bounded size. Read fail-soft: no column or no text = changes run exactly as before.
// PROJECT_KNOWLEDGE_ENABLED=false is the kill switch (routes answer 404 and nothing is sent to the worker).
import { looksLikePastedCode } from './promptGuard.js';
import { redactForLog } from '../services/chatSecrets.js';

export const KNOWLEDGE_MAX = 1500;

export const knowledgeEnabled = () => process.env.PROJECT_KNOWLEDGE_ENABLED !== 'false';

/** Trimmed text with control characters removed and blank-line runs collapsed; '' when nothing is left. */
export function normalizeKnowledge(raw) {
    if (typeof raw !== 'string') return '';
    return raw
        .replace(/\r\n?/g, '\n')
        .replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, ' ')
        .replace(/[ \t]+/g, ' ')
        .replace(/\n{3,}/g, '\n\n')
        .trim();
}

/**
 * Check text the maker wants to save.
 * @returns {{text: string}|{refusal: 'knowledge_too_long'|'prompt_code'|'prompt_url'|'knowledge_secret'}}
 */
export function checkKnowledge(raw) {
    const text = normalizeKnowledge(raw);
    if (text.length > KNOWLEDGE_MAX) return { refusal: 'knowledge_too_long' };
    if (!text) return { text: '' };
    if (looksLikePastedCode(text)) return { refusal: 'prompt_code' };
    if (/https?:\/\/\S+/i.test(text)) return { refusal: 'prompt_url' };
    if (redactForLog(text) !== text) return { refusal: 'knowledge_secret' };
    return { text };
}

export const KNOWLEDGE_MESSAGES = {
    knowledge_too_long: `Please keep the instructions under ${KNOWLEDGE_MAX} characters.`,
    prompt_code: 'Please write the instructions in plain language instead of pasting code.',
    prompt_url: 'Please write the instructions in your own words instead of pasting web addresses.',
    knowledge_secret: 'The instructions seem to contain a key or password. Remove it and add keys on the app page instead.',
};

/** The saved text for one project, or '' (no column yet, no row, a read error, or switched off). Never throws. */
export async function readKnowledge(supabase, projectId) {
    if (!knowledgeEnabled()) return '';
    try {
        const { data, error } = await supabase.from('projects').select('knowledge').eq('id', projectId).single();
        if (error || !data) return '';
        return normalizeKnowledge(data.knowledge || '').slice(0, KNOWLEDGE_MAX);
    } catch {
        return '';
    }
}
