// "Ask, then build". The build worker's one model call may answer a new build with a question and 2 to 4 options instead of an app
// (worker/lib/ask.js). The API stores the question on the project (status 'question', column build_question), shows it to the client,
// and builds what the person chose. Off unless ASK_THEN_BUILD_ENABLED is exactly "true": then the worker is never asked to ask.
//
// Clients that can show a question say so (body capabilities: ["ask"], and ?ask=1 on reads). The Android app and website that cannot
// (installed versions, old tabs) get the question as the text of a stopped build, and can answer by adding to their request and sending
// it again. Other callers (iOS, SMS, WhatsApp, scripts) cannot show either, so they are built as before.
//
// Abandoned: a question nobody answered for 24 hours is counted once (question_abandoned).
import { channelFromRequest } from './appEvents.js';

export const MAX_ROUNDS = 3;             // questions per project; after the third, a typed answer is built without asking again
export const MAX_ANSWER_CHARS = 1000;
export const REPLY_WINDOW_MS = 60 * 60 * 1000;
export const ABANDON_AFTER_MS = 24 * 60 * 60 * 1000;
export const ASK_LIMITS = Object.freeze({ question: 300, label: 80, result: 240, replyHint: 200, minOptions: 2, maxOptions: 4 });
const DEFAULT_REPLY_HINT = 'Add the number of your choice, or your own wish, to the end of your request and send it again.';

export const askEnabled = (env = process.env) => env.ASK_THEN_BUILD_ENABLED === 'true';
export const clientCanAsk = (req) => (Array.isArray(req?.body?.capabilities) && req.body.capabilities.includes('ask')) || req?.query?.ask === '1';
/** May this build come back as a question? */
export const mayAsk = (req, env) => askEnabled(env) && (clientCanAsk(req) || ['android', 'web'].includes(channelFromRequest(req)));

// Model text shown to the person: one line, no control characters, no links, bounded.
function clean(v, max) {
    if (typeof v !== 'string') return '';
    const s = v.replace(/https?:\/\/\S+/gi, '').replace(/[\u0000-\u001f\u007f‪-‮⁦-⁩]+/g, ' ').replace(/\s+/g, ' ').trim();
    const chars = Array.from(s);
    return chars.length <= max ? s : `${chars.slice(0, max - 1).join('')}…`;
}

/** The worker's question, checked again here: { question, options: [{label, result}], replyHint } or null. */
export function normalizeQuestion(raw) {
    if (!raw || typeof raw !== 'object') return null;
    const question = clean(raw.question, ASK_LIMITS.question);
    const options = (Array.isArray(raw.options) ? raw.options : [])
        .map((o) => ({ label: clean(o?.label, ASK_LIMITS.label), result: clean(o?.result, ASK_LIMITS.result) }))
        .filter((o) => o.label)
        .slice(0, ASK_LIMITS.maxOptions);
    if (!question || options.length < ASK_LIMITS.minOptions) return null;
    return { question, options, replyHint: clean(raw.replyHint, ASK_LIMITS.replyHint) };
}

/** The stored state after a question was asked. `base` is the original request; earlier answers are kept. */
export function askedState(prev, base, q, { ui, now = Date.now() } = {}) {
    return {
        v: 1, base: prev?.base ?? base, question: q.question, options: q.options, replyHint: q.replyHint,
        round: (prev?.round || 0) + 1, answers: prev?.answers || [], ui: ui === 'text' ? 'text' : 'native', askedAt: new Date(now).toISOString(),
    };
}

/** The stored state after the person answered: `option` is an index into the open question, else `text` is their own words. */
export function answeredState(state, { option, text }) {
    const chosen = Number.isInteger(option) ? state.options[option] : null;
    const answer = chosen ? { question: state.question, label: chosen.label, result: chosen.result } : { question: state.question, text };
    return { ...state, answers: [...(state.answers || []), answer] };
}

/** The request the builder gets once there are answers: the original words, then what was asked and answered. */
export function composePrompt(state) {
    const lines = (state.answers || []).map((a) => (a.text
        ? `You asked: ${a.question}\nThe person answered in their own words: ${a.text}`
        : `You asked: ${a.question}\nThe person chose: ${a.label}${a.result ? ` (${a.result})` : ''}`));
    if (!lines.length) return state.base;
    return `${state.base}\n\nBefore building, the person was asked and answered. Build what the answer describes, and nothing else in its place.\n${lines.join('\n')}`;
}

/** After a chosen option nothing more is asked. A typed answer may still be impossible, so it may be asked about, up to MAX_ROUNDS. */
export function mayAskAgain(state) {
    const last = state?.answers?.at(-1);
    if (!last) return true;
    return Boolean(last.text) && (state.round || 0) < MAX_ROUNDS;
}

/** What a client that can show the question gets. */
export const publicQuestion = (state) => ({ question: state.question, options: state.options.map(({ label, result }) => ({ label, result })), round: state.round });

/** The same question as plain text, for a client that can only show the message of a stopped build. */
export function textFallback(state) {
    const list = state.options.map((o, i) => `${i + 1}. ${o.label}${o.result ? `: ${o.result}` : ''}`).join('\n');
    return `${state.question}\n\n${list}\n\n${state.replyHint || DEFAULT_REPLY_HINT}`;
}

/**
 * Is `prompt` the earlier request with an answer added at the end (how a client without the question screen replies)?
 * Returns { option } for a bare option number, { text } for anything else added, or null.
 */
export function parseTextReply(prompt, state) {
    const base = String(state?.base || '').trim();
    const sent = String(prompt || '').trim();
    if (!base || !sent.startsWith(base)) return null;
    const added = sent.slice(base.length).replace(/^[\s.,;:!?\-–—>)\]]+/, '').trim();
    if (!added || added.length > MAX_ANSWER_CHARS) return null;
    const n = /^[#([]?\s*([1-4])\s*[.)\]]?\s*(?:번)?$/.exec(added.normalize('NFKC'));
    if (n && Number(n[1]) <= state.options.length) return { option: Number(n[1]) - 1 };
    return { text: added };
}

// ---------------------------------------------------------------- storage
// Every read fails soft: without the column (migration not applied) there is simply no question.

export async function readQuestion(db, projectId) {
    try {
        const { data, error } = await db.from('projects').select('build_question').eq('id', projectId).maybeSingle();
        const s = !error && data?.build_question;
        return s && typeof s.base === 'string' && Array.isArray(s.options) ? s : null;
    } catch { return null; }
}

/** The person's newest question still waiting, if `prompt` is a text reply to it: { projectId, state, reply } or null. */
export async function findTextReply(db, userId, prompt, now = Date.now()) {
    try {
        const { data, error } = await db.from('projects').select('id, build_question').eq('creator_id', userId).eq('status', 'question')
            .gte('created_at', new Date(now - REPLY_WINDOW_MS).toISOString()).order('created_at', { ascending: false }).limit(5);
        if (error || !Array.isArray(data)) return null;
        for (const row of data) {
            const state = row?.build_question;
            if (!state || state.closedAt || !Array.isArray(state.options)) continue;
            const reply = parseTextReply(prompt, state);
            if (reply) return { projectId: row.id, state, reply };
        }
        return null;
    } catch { return null; }
}

/** Marks an old question as answered elsewhere, so it is not counted as abandoned or answered twice. Best effort. */
export async function closeQuestion(db, projectId, state, now = Date.now()) {
    try { await db.from('projects').update({ build_question: { ...state, closedAt: new Date(now).toISOString() } }).eq('id', projectId).eq('status', 'question'); } catch { /* metrics only */ }
}

// ---------------------------------------------------------------- abandoned questions
export function createAskSweep({ client, emit, now = () => Date.now() }) {
    /** Counts each question left unanswered for a day, once. Never throws. Returns the number counted. */
    return async function sweep() {
        let counted = 0;
        try {
            const cutoff = now() - ABANDON_AFTER_MS;
            const { data, error } = await client.from('projects').select('id, creator_id, build_question').eq('status', 'question')
                .is('build_question->>abandonedAt', null).is('build_question->>closedAt', null).lt('created_at', new Date(cutoff).toISOString()).limit(100);
            if (error || !Array.isArray(data)) return 0;
            for (const row of data) {
                const s = row?.build_question;
                if (!s || s.abandonedAt || s.closedAt || !(Date.parse(s.askedAt) < cutoff)) continue;
                const marked = await client.from('projects').update({ build_question: { ...s, abandonedAt: new Date(now()).toISOString() } })
                    .eq('id', row.id).eq('status', 'question').select('id');
                if (marked.error || !marked.data?.length) continue;
                counted++;
                emit('question_abandoned', { userId: row.creator_id, props: { question_ui: s.ui, option_count: s.options?.length, count: s.round } });
            }
        } catch { /* the sweep must never break anything */ }
        return counted;
    };
}
