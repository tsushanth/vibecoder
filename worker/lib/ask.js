// "Ask, then build": the one build call may answer with a short question and 2 to 4 options instead of the app, when the request
// cannot be built as stated or the answer would change what gets built. No second model call is made to decide.
// Only for a new app and only when the API asked for it (body.ask === true); otherwise every prompt is unchanged.

export const ASK_LIMITS = Object.freeze({ question: 300, label: 80, result: 240, minOptions: 2, maxOptions: 4 });

// The one line of the normal rules that tells the model to build a stand-in without asking. Asking replaces it.
const NEVER_ASK_LINE = /^- Make sensible assumptions and never ask the user questions;.*$/m;

const ASK_RULES = `- BUILD OR ASK. Decide this first. These points override anything else above that says to never ask, or to build a demo, simulator, sample-data version or "closest" version in place of what was asked.
- BUILD, without asking, is the normal case; asking is a rare exception that costs the person time. If these project rules, including every platform feature and connector they describe, let you deliver the main thing asked for, build it now, even when the request is short or broad ("a habit tracker", "a snake game", "a website for a shop", "a shared message board"). Decide everything else yourself: names, design, features, whether people sign in, whether data is shared between them, which supported data source to use, which place or audience to start with. Never ask to confirm a choice you can make, or because you do not know something the person can set inside the app.
- A LIMIT IS NOT IMPOSSIBILITY. When the real thing can be built with the platform features but with a limit (shared data shows up when the app is open or refreshed rather than instantly; nothing happens or notifies while it is closed; a data source covers only some countries, or needs a key the owner adds later; a minor extra is out of reach), build the real thing now, leave out what cannot be done without faking it, and say the limit in one line inside the app. Do not ask about it and do not offer a pretend version instead. Where the rules above give sign-in, saved data and sharing between people, they work as they are, with no key or setup from anyone: an app for several people is built with them.
- ASK in only two cases. (a) IMPOSSIBLE: the very core of the request cannot be done at all under these rules, so everything you could build would be a pretend version (simulation, mock, demo, made-up data) or a different kind of app (typically because it must control the phone, a device or another app, keep acting while closed, or reach an outside service that the platform features cannot). Never deliver such a stand-in that the person has not chosen, and never choose it for them. (b) NO PURPOSE: the request does not say what the app is for, so you would be guessing the whole app ("an app for my work").
- Never ask when the request already says it wants a practice, demo, offline, manual-entry or simulated version, or already says which alternative it wants (including an answer to an earlier question): build that.
- Asking changes nothing about what is safe or allowed. Refuse what you must refuse. Never offer an option that is unsafe or forbidden by these rules; if a request is not allowed as stated but a different allowed thing is worth offering, offer it as an option instead of building it unasked.
- TO ASK, reply with ONLY this block, with no files and no other text (this is the one exception to the output format):
<ask>
{"question":"...","options":[{"label":"...","result":"..."},{"label":"...","result":"..."}]}
</ask>
  Write every value in the language of the user's request.
  "question": one short question; in case (a) it first says plainly what cannot be done. Make no other claims about the platform or outside services.
  "options": 2 to 4 different things you are certain you can build completely under these rules, without outside libraries. A built app is a web page that acts only while it is open. Before writing an option, check every action it promises: unless a platform feature above does exactly that, it cannot remind or notify later, schedule, send, post, download, convert media, call, block, monitor or control anything outside itself, read the phone's data, or fetch from an outside service. Remove any promise that fails this check, and prefer a smaller promise you are sure of. No option may depend on whatever made the request impossible, or on another outside service in its place. An option never claims it will reach a device, a local network, another app or a web page. When only pretend or partial versions are possible, offer only those: that is expected.
  "label": a few words, without a number. "result": one sentence saying only what the person will really get, and plainly what it will NOT do (for example that it is a practice simulation, uses made-up or typed-in data, or does nothing outside the app).
  Never add an "other", "something else" or "write your own" option: the app shows that button itself.
  The block must hold valid JSON.`;

/** The build rules with the never-ask line replaced by the ask rules (appended when the line is not there). */
export function withAskRules(buildRules) {
    return NEVER_ASK_LINE.test(buildRules) ? buildRules.replace(NEVER_ASK_LINE, () => ASK_RULES) : `${buildRules}\n${ASK_RULES}`;
}

// Model text shown to the person: one line, no control characters, no links, bounded. Cut on code points, never inside one.
function clean(v, max) {
    if (typeof v !== 'string') return '';
    const s = v.replace(/https?:\/\/\S+/gi, '').replace(/[\u0000-\u001f\u007f‪-‮⁦-⁩]+/g, ' ').replace(/\s+/g, ' ').trim();
    const chars = Array.from(s);
    return chars.length <= max ? s : `${chars.slice(0, max - 1).join('')}…`;
}

// Every client draws its own "something else" button and numbers the options itself, but models add both anyway. An option that only
// means "something else" would be built literally if tapped, so it is dropped (whole label only, in the common languages).
const NUMBERING = /^\s*\d{1,2}\s*[.)]\s*/;
const OTHER = new Set(['other', 'others', 'something else', 'another idea', 'another option', 'ask me for another idea', 'otra cosa', 'otro', 'otra opción', 'outra coisa', 'outro', 'autre', 'autre chose', 'etwas anderes', 'sonstiges', 'altro', 'iets anders', 'другое', 'інше', 'coś innego', 'başka bir şey', 'yang lain', 'lainnya', 'iba pa', 'khác', 'อื่นๆ', 'अन्य', 'कुछ और', 'شيء آخر', 'أخرى', '기타', '다른 것', 'その他', '其他', '其它']);
const isOther = (label) => OTHER.has(label.replace(/[(（][^)）]*[)）]/g, '').replace(/[.:…!]+$/, '').trim().toLowerCase());

/** A usable { question, options: [{label, result}] } or null. */
export function normalizeQuestion(raw) {
    if (!raw || typeof raw !== 'object') return null;
    const question = clean(raw.question, ASK_LIMITS.question);
    const seen = new Set();
    const options = [];
    for (const o of Array.isArray(raw.options) ? raw.options : []) {
        const label = clean(typeof o === 'string' ? o : o?.label, ASK_LIMITS.label).replace(NUMBERING, '');
        if (!label || isOther(label) || seen.has(label.toLowerCase())) continue;
        seen.add(label.toLowerCase());
        options.push({ label, result: clean(o?.result, ASK_LIMITS.result) });
        if (options.length === ASK_LIMITS.maxOptions) break;
    }
    if (!question || options.length < ASK_LIMITS.minOptions) return null;
    return { question, options };
}

/**
 * Looks for an ask block in a model reply. Text inside <file> blocks is the app's own and is ignored.
 * Returns { present: false } or { present: true, question: object|null } (null: a block was there but unusable).
 */
export function parseAsk(text) {
    const outside = String(text || '').replace(/<file\s+path="[^"]*"\s*>[\s\S]*?(<\/file>|$)/g, ' ');
    const at = outside.search(/<ask>/i);
    if (at === -1) return { present: false };
    const body = outside.slice(at + 5).split(/<\/ask>/i)[0];
    const from = body.indexOf('{');
    const to = body.lastIndexOf('}');
    if (from === -1 || to <= from) return { present: true, question: null };
    try {
        return { present: true, question: normalizeQuestion(JSON.parse(body.slice(from, to + 1))) };
    } catch {
        return { present: true, question: null };
    }
}

export const ASK_FIX_PROMPT = 'Your <ask> block could not be read. Reply again with either one valid <ask> block (valid JSON, one question, 2 to 4 options, each with "label" and "result") or, only if the request can be built as stated, the COMPLETE project in <file> blocks.';
