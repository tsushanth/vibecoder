// Questions that don't stop the build. For a client that can show them (body.openQuestions === true from the API), a new build no
// longer waits for the maker's answers: it is built at once with a clearly labelled default for each open question, and the build
// reports which questions it answered with a default. The API shows them as cards and folds each answer in as a follow-up change.
//
// Which questions apply is decided by the build model itself, in the same call (no extra call, no added time, any language): the
// rules list the catalogue (lib/vendor/openQuestionsCatalog.js) and the reply ends with an <open_questions> block. The deterministic
// WhatsApp and poll detection of lib/appslots.js is a floor under it. Off unless OPEN_QUESTIONS_ENABLED is exactly "true".
import { QUESTIONS, BY_ID, MAX_OPEN } from './vendor/openQuestionsCatalog.js';

export const openQuestionsOn = (env = process.env) => env.OPEN_QUESTIONS_ENABLED === 'true';

const KIND_NAMES = {
    shop: 'SHOP OR MENU that takes orders', poll: 'POLL OR TEAM APP that several people use together', booking: 'BOOKING OR APPOINTMENTS',
    tracker: 'PERSONAL TRACKER, JOURNAL OR LIST', game: 'GAME', ai: 'AI ASSISTANT OR AI TOOL', business: 'BUSINESS OR TEAM TOOL',
    site: 'WEBSITE OR PAGE for a person or business', any: 'ANY APP',
};

function catalogueLines() {
    const kinds = [...new Set(QUESTIONS.map((q) => q.kind))];
    return kinds.map((k) => `  ${KIND_NAMES[k] || k}:\n${QUESTIONS.filter((q) => q.kind === k).map((q) => {
        const d = q.options.find((o) => o.id === q.recommended);
        return `    - "${q.id}": open when ${q.applies}. DEFAULT: ${d.build}.`;
    }).join('\n')}`).join('\n');
}

/** The build rules for open questions (added to the project rules of a new build). */
export function openQuestionRules() {
    return `- OPEN QUESTIONS. Never stop to ask: build the whole app now. Some choices only the maker can make; the maker is shown them as questions after this build and each answer becomes a later change. For each question below that fits this request and that the request does NOT already answer, build its DEFAULT exactly as written, and mark every example value in the app as an example to replace. Do not build a settings panel for these values and do not mention these questions inside the app.
${catalogueLines()}
- AFTER THE LAST FILE (and after any <notes> block) add one <open_questions> block, the other exception to "no text outside the <file> blocks":
<open_questions>
{"language":"<ISO 639-1 code of the language the person's request is written in, e.g. en, es, ru>","ids":["<question id>", "..."]}
</open_questions>
  "ids": the questions above whose DEFAULT you built because the request left them open, most important first, at most ${MAX_OPEN}. Leave out questions the request answers and questions that do not fit this app. An empty list is fine. Valid JSON.`;
}

const LANG = /^[a-z]{2,3}(?:-[A-Za-z]{2,4})?$/;

/** { language, ids } from a model reply, or null when there is no readable block. Unknown ids are dropped. Text inside files is ignored. */
export function parseOpenQuestions(text) {
    const outside = String(text || '').replace(/<file\s+path="[^"]*"\s*>[\s\S]*?(<\/file>|$)/g, ' ').replace(/<edit\s+path="[^"]*"\s*>[\s\S]*?(<\/edit>|$)/g, ' ');
    const at = outside.search(/<open_questions>/i);
    if (at === -1) return null;
    const body = outside.slice(at + '<open_questions>'.length).split(/<\/open_questions>/i)[0];
    const from = body.indexOf('{');
    const to = body.lastIndexOf('}');
    if (from === -1 || to <= from) return null;
    let raw;
    try { raw = JSON.parse(body.slice(from, to + 1)); } catch { return null; }
    if (!raw || typeof raw !== 'object') return null;
    const ids = [...new Set((Array.isArray(raw.ids) ? raw.ids : []).filter((i) => typeof i === 'string' && BY_ID[i]))];
    const language = typeof raw.language === 'string' && LANG.test(raw.language.trim()) ? raw.language.trim() : null;
    return { language, ids };
}

/**
 * The questions this build reports: the model's, with the deterministic floor of lib/appslots.js.
 *   - a WhatsApp shop built with the sample number always has shop.whatsapp_number first; one given a number or set to "copy" never has it
 *   - a shared app whose voter identity was not said has poll.voter_identity; one where it was said never has it; a shared app never has game.scores
 * Returns { language, ids } (ids may be empty) — never null.
 */
export function openQuestionsFor(parsed, slots, { fallbackLanguage = 'en' } = {}) {
    let ids = [...(parsed?.ids || [])];
    const wa = slots?.whatsapp;
    if (wa) {
        ids = ids.filter((i) => i !== 'shop.whatsapp_number');
        if (wa.mode === 'sample') ids.unshift('shop.whatsapp_number');
    }
    const poll = slots?.poll;
    if (poll) {
        // a shared app already shares its scores: "should high scores be shared?" is answered
        ids = ids.filter((i) => i !== 'poll.voter_identity' && i !== 'game.scores');
        if (!poll.explicit && !poll.asked) ids.splice(wa?.mode === 'sample' ? 1 : 0, 0, 'poll.voter_identity');
    }
    const language = parsed?.language || slots?.lang || fallbackLanguage;
    return { language, ids: [...new Set(ids)].slice(0, MAX_OPEN) };
}

/**
 * Wraps the model client so that every reply is read for an <open_questions> block; the latest readable block wins (a repair reply is
 * not asked for it again, so the first draft's block usually stands).
 */
export function createOpenQuestionsRecorder() {
    let last = null;
    return {
        get parsed() { return last; },
        wrapLlm(llm) {
            if (!llm) return llm;
            return new Proxy(llm, {
                get(target, key) {
                    if (key === 'chat') {
                        return async (...args) => {
                            const res = await target.chat(...args);
                            try { const p = parseOpenQuestions(res?.text); if (p) last = p; } catch { /* never breaks a build */ }
                            return res;
                        };
                    }
                    const v = Reflect.get(target, key, target);
                    return typeof v === 'function' ? v.bind(target) : v;
                },
            });
        },
    };
}
