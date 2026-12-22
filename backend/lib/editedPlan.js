// An outline the person changed before pressing Build (plan first, 2026-12-21). A signed plan (lib/planToken.js) proves the
// server wrote it; an edited one is the person's own words, so it gets the same checks as the request itself before it reaches the
// builder: plain language (no pasted code), no web addresses, no credentials, bounded size. Used only while plans reach the builder
// (PLAN_TO_BUILDER_ENABLED); otherwise the build goes on from the request alone, exactly as before.
import { looksLikePastedCode } from './promptGuard.js';
import { redactForLog } from '../services/chatSecrets.js';

export const EDITED_PLAN_LIMITS = { summary: 400, feature: 120, features: 8, style: 200 };

const clean = (v, max) => (typeof v === 'string' ? v.replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max) : '');

/** {summary, features, style} with every part trimmed and capped, or null when nothing usable is left. */
export function normalizeEditedPlan(raw) {
    if (!raw || typeof raw !== 'object') return null;
    const summary = clean(raw.summary, EDITED_PLAN_LIMITS.summary);
    const features = (Array.isArray(raw.features) ? raw.features : []).map((f) => clean(f, EDITED_PLAN_LIMITS.feature)).filter(Boolean).slice(0, EDITED_PLAN_LIMITS.features);
    const style = clean(raw.style, EDITED_PLAN_LIMITS.style);
    if (!summary && features.length === 0) return null;
    return { summary, features, style };
}

/**
 * What to do with `approvedPlan` + `planEdited: true` from a /generate body.
 * @returns {{plan: object|null, refusal?: 'prompt_code'|'prompt_url'|'plan_secret'}}
 *   plan null with no refusal = nothing usable or not an edited plan (the other plan sources apply).
 */
export function readEditedPlan(body, { enabled }) {
    if (!enabled || body?.planEdited !== true) return { plan: null };
    const plan = normalizeEditedPlan(body.approvedPlan);
    if (!plan) return { plan: null };
    const text = [plan.summary, ...plan.features, plan.style].join('\n');
    if (looksLikePastedCode(text)) return { plan: null, refusal: 'prompt_code' };
    if (/https?:\/\/\S+/i.test(text)) return { plan: null, refusal: 'prompt_url' };
    // a pasted key in the outline would go to the model provider: the request's own vault capture does not cover this text
    if (redactForLog(text) !== text) return { plan: null, refusal: 'plan_secret' };
    return { plan };
}

export const EDITED_PLAN_MESSAGES = {
    prompt_code: 'Please describe your app in plain language in the outline instead of pasting code.',
    prompt_url: 'Please describe your app in your own words in the outline instead of pasting web addresses.',
    plan_secret: 'The outline seems to contain a key or password. Remove it and add keys on the app page after the build.',
};
