// Open questions on the API side (feature "questions that don't stop the build"). The worker builds a new app at once with a
// default for each open question and reports { language, ids } (worker/lib/openquestions.js). The API keeps them on the project
// (column open_questions), shows them in the request's language to clients that can show cards (capability "openQuestions"), and
// folds an answer in: the default is kept with no change, another option or the person's own words become a follow-up change that
// is not counted against the person's changes. Off unless OPEN_QUESTIONS_ENABLED is exactly "true".
import fs from 'node:fs';
import { BY_ID, MAX_OPEN, QUESTIONS, foldAnswer } from './catalog.js';

export const openQuestionsEnabled = (env = process.env) => env.OPEN_QUESTIONS_ENABLED === 'true';
export const clientCanOpen = (req) => (Array.isArray(req?.body?.capabilities) && req.body.capabilities.includes('openQuestions')) || req?.query?.openQuestions === '1';
/** Does this build use open questions instead of asking first? Only for a client that can show the cards. */
export const mayOpen = (req, env = process.env) => openQuestionsEnabled(env) && clientCanOpen(req);

// ---------------------------------------------------------------- languages
// Every language a VibeBuild client ships (Android's values-* folders, the Telegram bot, the website). Texts other than English are
// machine-translated from English and need a native review (each file says so).
export const TEXT_LANGUAGES = Object.freeze(['en', 'af', 'am', 'ar', 'az', 'be', 'bg', 'bn', 'bs', 'ca', 'cs', 'da', 'de', 'el', 'es', 'et', 'eu', 'fa', 'fi', 'fr', 'gl', 'gu', 'he', 'hi', 'hr', 'hu', 'hy', 'id', 'is', 'it', 'ja', 'ka', 'kk', 'km', 'kn', 'ko', 'ky', 'lo', 'lt', 'lv', 'mk', 'ml', 'mn', 'mr', 'ms', 'my', 'nb', 'ne', 'nl', 'pa', 'pl', 'pt', 'ro', 'ru', 'si', 'sk', 'sl', 'sq', 'sr', 'sv', 'sw', 'ta', 'te', 'th', 'tl', 'tr', 'uk', 'ur', 'uz', 'vi', 'zh', 'zh-TW', 'zh-HK', 'zu']);
const ALIASES = { in: 'id', iw: 'he', ji: 'yi', no: 'nb', nn: 'nb', fil: 'tl', 'zh-cn': 'zh', 'zh-hans': 'zh', 'zh-sg': 'zh', 'zh-hant': 'zh-TW', 'zh-tw': 'zh-TW', 'zh-hk': 'zh-HK', 'zh-mo': 'zh-HK', 'b+zh+hant': 'zh-TW' };

/** The catalogue language for a tag (es, pt-BR, zh-Hant, in, ...), or null. */
export function textLanguage(tag) {
    if (typeof tag !== 'string' || !tag.trim()) return null;
    const t = tag.trim().replace(/_/g, '-').toLowerCase().replace(/^b\+/, 'b+');
    if (ALIASES[t]) return ALIASES[t];
    if (t.startsWith('zh-')) return /hant|tw/.test(t) ? 'zh-TW' : /hk|mo/.test(t) ? 'zh-HK' : 'zh';
    const base = t.split(/[-+]/)[0];
    const b = ALIASES[base] || base;
    return TEXT_LANGUAGES.includes(b) ? b : null;
}

const cache = new Map();
function texts(lang) {
    if (lang === 'en') return null;
    if (cache.has(lang)) return cache.get(lang);
    let t = null;
    try { t = JSON.parse(fs.readFileSync(new URL(`./texts/${lang}.json`, import.meta.url), 'utf8')); } catch { t = null; }
    cache.set(lang, t);
    return t;
}

/** One question's texts in a language (falls back to English per text). */
export function questionTexts(id, lang) {
    const q = BY_ID[id];
    if (!q) return null;
    const t = texts(lang)?.[id] || {};
    const pick = (a, b) => (typeof a === 'string' && a.trim() ? a : b);
    return {
        question: pick(t.question, q.en.question),
        options: Object.fromEntries(q.options.map((o) => {
            const en = q.en.options[o.id]; const tr = Array.isArray(t.options?.[o.id]) ? t.options[o.id] : [];
            return [o.id, [pick(tr[0], en[0]), pick(tr[1], en[1])]];
        })),
        free: q.free ? pick(t.free, q.en.free) : null,
    };
}

// ---------------------------------------------------------------- state
// Stored on projects.open_questions: { v: 1, language, items: [{ id, status, answer?, at }], at }.
//   status: open | kept (the default stays) | changing (a follow-up change is running) | answered (the change was made)
export const STATUSES = Object.freeze(['open', 'kept', 'changing', 'answered']);

/** The worker's report, checked again here: { language, ids } or null. */
export function normalizeReport(raw) {
    if (!raw || typeof raw !== 'object' || !Array.isArray(raw.ids)) return null;
    const ids = [...new Set(raw.ids.filter((i) => typeof i === 'string' && BY_ID[i]))].slice(0, MAX_OPEN);
    if (!ids.length) return null;
    return { language: textLanguage(raw.language) || 'en', ids };
}

export function initialState(report, { now = Date.now() } = {}) {
    const at = new Date(now).toISOString();
    return { v: 1, language: report.language, items: report.ids.map((id) => ({ id, status: 'open', at })), at };
}

/** The state with one item changed. Unknown ids leave it as it is. */
export function withItem(state, id, patch, { now = Date.now() } = {}) {
    if (!state?.items?.some((i) => i.id === id)) return state;
    return { ...state, items: state.items.map((i) => (i.id === id ? { ...i, ...patch, at: new Date(now).toISOString() } : i)) };
}

/**
 * What a client gets: the questions with their texts, the recommended option first and marked, what the app uses now.
 * lang: the request's language from the state, else the client's UI locale, else English.
 */
export function publicQuestions(state, { uiLocale = null } = {}) {
    if (!state || !Array.isArray(state.items)) return [];
    const lang = textLanguage(state.language) || textLanguage(uiLocale) || 'en';
    return state.items.filter((i) => BY_ID[i.id]).map((item) => {
        const q = BY_ID[item.id];
        const t = questionTexts(item.id, lang);
        const order = [q.recommended, ...q.options.map((o) => o.id).filter((o) => o !== q.recommended)];
        const answer = item.answer && (item.answer.option ? { option: item.answer.option } : { text: String(item.answer.text || '') });
        return {
            id: item.id,
            status: item.status,
            question: t.question,
            options: order.map((o) => ({ id: o, label: t.options[o][0], result: t.options[o][1], recommended: o === q.recommended })),
            free: t.free,
            usingNow: t.options[q.recommended][0],
            ...(answer && { answer }),
        };
    });
}

/** Any question still waiting for the maker. */
export const hasOpen = (state) => Boolean(state?.items?.some((i) => i.status === 'open'));

/**
 * Plans an answer: { keep: true } for the default, { prompt } for a change, or { error, status } when it cannot be used.
 * Only an open question can be answered (a running or finished one cannot).
 */
export function planAnswer(state, id, answer) {
    const item = state?.items?.find((i) => i.id === id);
    if (!item) return { error: 'unknown_question', status: 404 };
    if (item.status !== 'open') return { error: item.status === 'changing' ? 'change_running' : 'already_answered', status: 409 };
    const r = foldAnswer(id, answer);
    if (r.error) return { error: r.error, status: 400 };
    return r;
}

/** The tweak description for an answer: what the maker answered (for the log and the builder), then the change. */
export function answerChange(id, prompt) {
    const q = BY_ID[id];
    return `The maker answered a question about this app ("${q.en.question}"). ${prompt}`;
}

// ---------------------------------------------------------------- storage (fails soft: without the column there are no open questions)
export async function readOpenQuestions(db, projectId) {
    try {
        const { data, error } = await db.from('projects').select('open_questions').eq('id', projectId).maybeSingle();
        const s = !error && data?.open_questions;
        return s && s.v === 1 && Array.isArray(s.items) ? s : null;
    } catch { return null; }
}

export async function writeOpenQuestions(db, projectId, state) {
    try {
        const { error } = await db.from('projects').update({ open_questions: state }).eq('id', projectId);
        if (error) { console.warn(`[open-questions] not stored code=${error.code || 'none'}`); return false; }
        return true;
    } catch (e) {
        console.warn(`[open-questions] not stored: ${e?.name || 'error'}`);
        return false;
    }
}

/** Runs follow-up changes for one project one after another: a second answer waits until the first change is done. */
export function createProjectQueue() {
    const tails = new Map();
    return {
        /** Resolves to a release function once it is this caller's turn. */
        async enter(projectId) {
            const before = tails.get(projectId) || Promise.resolve();
            let release;
            const mine = new Promise((r) => { release = r; });
            const tail = before.then(() => mine);
            tails.set(projectId, tail);
            await before;
            let done = false;
            return () => { if (done) return; done = true; release(); if (tails.get(projectId) === tail) tails.delete(projectId); };
        },
        busy: (projectId) => tails.has(projectId),
    };
}

export { QUESTIONS, BY_ID, MAX_OPEN };
