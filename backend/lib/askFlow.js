// "Ask, then build". The build worker's one model call may answer a new build with a question and 2 to 4 options instead of an app
// (worker/lib/ask.js). The API stores the question on the project (status 'question', column build_question), shows it to the client,
// and builds what the person chose. Off unless ASK_THEN_BUILD_ENABLED is exactly "true": then the worker is never asked to ask.
//
// Only a client that says it can show a question (body capabilities: ["ask"], and ?ask=1 on reads) is ever asked. Every other client
// (installed Android versions, the website before this change, iOS, SMS, WhatsApp, scripts) is built exactly as without this feature.
//
// Abandoned: a question nobody answered for 24 hours is counted once (question_abandoned). Since the stale-question sweep below settles
// Android questions after 30 minutes, this now counts only the other channels.

export const MAX_ROUNDS = 3;             // questions per project; after the third, a typed answer is built without asking again
export const MAX_ANSWER_CHARS = 1000;
export const ABANDON_AFTER_MS = 24 * 60 * 60 * 1000;
export const ASK_LIMITS = Object.freeze({ question: 300, label: 80, result: 240, minOptions: 2, maxOptions: 4 });

// Questions nobody answers. Every answer on record came within 9 minutes of its question (25 Android answers to 25 Dec 2026: median
// 52 s, 95% within 2.7 min, slowest 8.9 min), so a question still open after 30 minutes will not be answered: the project would wait in "question" for
// good and the person, who has left, never gets an app. Such a question is settled (answerStaleQuestions in routes/projects.routes.js):
// the person's latest one is built with its first option, as if they had tapped it; one after which they started another build (the
// question card's "Edit prompt" or "New app") was answered by that build and is closed instead of built twice.
// On while asking is on; QUESTION_AUTO_ANSWER=off is the off switch.
export const AUTO_ANSWER_AFTER_MS = 30 * 60 * 1000;
// A question older than this when it is settled (the backlog from before this change) is built without the "ready" push.
export const AUTO_ANSWER_PUSH_MAX_MS = 24 * 60 * 60 * 1000;
export const SUPERSEDED_REASON = 'QUESTION_SUPERSEDED';

export const askEnabled = (env = process.env) => env.ASK_THEN_BUILD_ENABLED === 'true';

// "Go ahead with the best default" (owner, 29 Dec 2026). Off unless BEST_DEFAULT_ENABLED is exactly "true". When on:
//   - no build is asked to ask (mayAsk is false for every client); the worker gets bestDefault: true and builds the most likely meaning,
//     saying what it assumed in the notes ("changed", plus an "assumed" key that the API logs as best_default_used and does not show);
//   - a vague problem report on a change gets the most likely fix instead of a question back (worker BEST_DEFAULT_DIAGNOSE_RULE);
//   - a question that is still open (asked before the switch, or by a worker that still asks) is settled after BEST_DEFAULT_TIMEOUT_MS
//     instead of 30 minutes, logged as question_auto_answered with the option used, exactly as before.
// Timeout from the data (30 days to 29 Dec, real users): of 99 questions people answered themselves, 86 were answered within 2 minutes,
// 93 within 3, 95 within 5 and all within 10; median 48 s. 3 minutes keeps 94% of human answers and ends the 30-minute waits.
export const BEST_DEFAULT_TIMEOUT_MS = 3 * 60 * 1000;
export const bestDefaultEnabled = (env = process.env) => env.BEST_DEFAULT_ENABLED === 'true';
/** How long an open question waits before the sweep builds its first option. */
export function autoAnswerAfterMs(env = process.env) {
    if (!bestDefaultEnabled(env)) return AUTO_ANSWER_AFTER_MS;
    const n = Number.parseInt(env.BEST_DEFAULT_TIMEOUT_MS ?? '', 10);
    return Number.isFinite(n) && n >= 60_000 && n <= AUTO_ANSWER_AFTER_MS ? n : BEST_DEFAULT_TIMEOUT_MS;
}
/** The assumption the builder reported with best default on (notes.assumed), cleaned, or null. Logged, never shown on its own. */
export const assumedFrom = (notes) => clean(notes?.assumed, ASK_LIMITS.result) || null;
export const autoAnswerEnabled = (env = process.env) => askEnabled(env) && String(env.QUESTION_AUTO_ANSWER || '').toLowerCase() !== 'off';

/**
 * What to do with an open question: 'wait' (not stale yet, or not readable), 'close' (the person started another build after it),
 * or 'build' (build its first option). `state` is the stored build_question; `newer` says whether the creator has a later project.
 */
export function staleQuestionAction(state, { newer, now = Date.now(), afterMs = AUTO_ANSWER_AFTER_MS } = {}) {
    if (!state || typeof state.base !== 'string' || !Array.isArray(state.options) || !state.options[0]?.label) return 'wait';
    const asked = Date.parse(state.askedAt);
    if (!Number.isFinite(asked) || now - asked < afterMs) return 'wait';
    return newer ? 'close' : 'build';
}
export const clientCanAsk = (req) => (Array.isArray(req?.body?.capabilities) && req.body.capabilities.includes('ask')) || req?.query?.ask === '1';
/** May this build come back as a question? Only for a client that can show one. */
export const mayAsk = (req, env) => askEnabled(env) && !bestDefaultEnabled(env) && clientCanAsk(req);

// Model text shown to the person: one line, no control characters, no links, bounded.
function clean(v, max) {
    if (typeof v !== 'string') return '';
    const s = v.replace(/https?:\/\/\S+/gi, '').replace(/[\u0000-\u001f\u007f‪-‮⁦-⁩]+/g, ' ').replace(/\s+/g, ' ').trim();
    const chars = Array.from(s);
    return chars.length <= max ? s : `${chars.slice(0, max - 1).join('')}…`;
}

/** The worker's question, checked again here: { question, options: [{label, result}] } or null. */
export function normalizeQuestion(raw) {
    if (!raw || typeof raw !== 'object') return null;
    const question = clean(raw.question, ASK_LIMITS.question);
    const options = (Array.isArray(raw.options) ? raw.options : [])
        .map((o) => ({ label: clean(o?.label, ASK_LIMITS.label), result: clean(o?.result, ASK_LIMITS.result) }))
        .filter((o) => o.label)
        .slice(0, ASK_LIMITS.maxOptions);
    if (!question || options.length < ASK_LIMITS.minOptions) return null;
    return { question, options };
}

/** The stored state after a question was asked. `base` is the original request; earlier answers are kept. */
export function askedState(prev, base, q, { now = Date.now() } = {}) {
    return { v: 1, base: prev?.base ?? base, question: q.question, options: q.options, round: (prev?.round || 0) + 1, answers: prev?.answers || [], askedAt: new Date(now).toISOString() };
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

// ---------------------------------------------------------------- a fresh question the sweep answered for the person
// Owner-approved wording (25 Dec 2026). Shown in the "ready" push of that build and, by a client that can show it, on the app's card;
// "Tap to change it" opens the question again (autoChoice) and POST /:id/answer builds the other option in the same project, once.
export const autoNoticeText = (label) => `You didn't answer, so we built the first option: ${label}. Tap to change it.`;

/** The question behind a fresh auto-answered build that may still be changed, for a client: null when there is none. */
export function autoChoice(state) {
    if (!state?.autoAnsweredAt || !state.autoFresh || state.changedAt || !Array.isArray(state.options)) return null;
    const last = state.answers?.at(-1);
    if (!last?.label) return null;
    const chosen = Math.max(0, state.options.findIndex((o) => o.label === last.label));
    return { question: state.question, options: state.options.map(({ label, result }) => ({ label, result })), round: state.round, chosen, label: last.label, notice: autoNoticeText(last.label) };
}

/** The person changed the option the sweep chose: the automatic answer is replaced by theirs, and it cannot be changed again here. */
export function changedState(state, { option, text }, { now = Date.now() } = {}) {
    const kept = { ...state, answers: (state.answers || []).slice(0, -1) };
    return { ...answeredState(kept, { option, text }), changedAt: new Date(now).toISOString(), answersBeforeChange: state.answers || [] };
}

/**
 * A change of option whose rebuild did not finish: the app that was built before is still in the row (bundle untouched until a new one
 * is ready), so the project goes back to it, ready and listed, with the automatic answer and "Tap to change it" as before.
 * Returns the state to store, or null when this is not such a change (then the build fails as any other).
 */
export function restoredAfterFailedChange(state, { now = Date.now() } = {}) {
    if (!state?.changedAt || !Array.isArray(state.answersBeforeChange)) return null;
    const { changedAt, answersBeforeChange, ...rest } = state;
    return { ...rest, answers: answersBeforeChange, changeFailedAt: new Date(now).toISOString() };
}

/** What a client that can show the question gets. */
export const publicQuestion = (state) => ({ question: state.question, options: state.options.map(({ label, result }) => ({ label, result })), round: state.round });

// ---------------------------------------------------------------- storage
// Every read fails soft: without the column (migration not applied) there is simply no question.

export async function readQuestion(db, projectId) {
    try {
        const { data, error } = await db.from('projects').select('build_question').eq('id', projectId).maybeSingle();
        const s = !error && data?.build_question;
        return s && typeof s.base === 'string' && Array.isArray(s.options) ? s : null;
    } catch { return null; }
}

// ---------------------------------------------------------------- abandoned questions
export function createAskSweep({ client, emit, now = () => Date.now() }) {
    /** Counts each question left unanswered for a day, once. Never throws. Returns the number counted. */
    return async function sweep() {
        let counted = 0;
        try {
            const cutoff = now() - ABANDON_AFTER_MS;
            const { data, error } = await client.from('projects').select('id, creator_id, build_question').eq('status', 'question')
                .is('build_question->>abandonedAt', null).lt('created_at', new Date(cutoff).toISOString()).limit(100);
            if (error || !Array.isArray(data)) return 0;
            for (const row of data) {
                const s = row?.build_question;
                if (!s || s.abandonedAt || !(Date.parse(s.askedAt) < cutoff)) continue;
                const marked = await client.from('projects').update({ build_question: { ...s, abandonedAt: new Date(now()).toISOString() } })
                    .eq('id', row.id).eq('status', 'question').select('id');
                if (marked.error || !marked.data?.length) continue;
                counted++;
                emit('question_abandoned', { userId: row.creator_id, props: { option_count: s.options?.length, count: s.round } });
            }
        } catch { /* the sweep must never break anything */ }
        return counted;
    };
}
