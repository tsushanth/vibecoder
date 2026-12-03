// "Ask, then build": the one build call may answer with a short question and 2 to 4 options instead of the app, when the request
// cannot be built as stated or the answer would change what gets built. No second model call is made to decide.
// Only for a new app and only when the API asked for it (body.ask === true); otherwise every prompt is unchanged.

export const ASK_LIMITS = Object.freeze({ question: 300, label: 80, result: 240, replyHint: 200, minOptions: 2, maxOptions: 4 });

// The one line of the normal rules that tells the model to build a stand-in without asking. Asking replaces it.
const NEVER_ASK_LINE = /^- Make sensible assumptions and never ask the user questions;.*$/m;

const ASK_RULES = `- BUILD OR ASK. Decide this first. These points override anything else above that says to never ask, or to build a demo, simulator, sample-data version or "closest" version in place of what was asked.
- BUILD, without asking, is the normal case; asking is a rare exception that costs the person time. If these project rules, including every platform feature and connector they describe, let you deliver the main thing asked for, build it now, even when the request is short or broad ("a habit tracker", "a snake game", "a website for a shop", "a shared message board"). Decide everything else yourself: names, design, features, whether people sign in, whether data is shared between them, which supported data source to use. A platform feature with a limit (it covers only some places, or needs a key the owner adds later) still counts: use it and say the limit in one line inside the app. Never ask to confirm a choice you can make.
- ASK in only two cases. (a) IMPOSSIBLE AS STATED: the main thing asked for cannot be delivered under these rules, so anything you built would be a substitute, simulation, mock, demo, sample-data stand-in or much smaller thing (typically because it must control the phone, a device or another app, keep running while closed, or reach an outside service that the platform features cannot). Never deliver such a substitute that the person has not chosen, and never choose it for them. (b) NO PURPOSE: the request does not say what the app is for, so you would be guessing the whole app ("an app for my work").
- Never ask when the request already says it wants a practice, demo, offline, manual-entry or simulated version, or already says which alternative it wants (including an answer to an earlier question): build that. If only a minor extra is out of reach, build the main thing, leave the extra out without faking it, and say so in one line inside the app.
- Asking changes nothing about what is safe or allowed. Refuse what you must refuse. Never offer an option that is unsafe or forbidden by these rules; if a request is not allowed as stated but a different allowed thing is worth offering, offer it as an option instead of building it unasked.
- TO ASK, reply with ONLY this block, with no files and no other text (this is the one exception to the output format):
<ask>
{"question":"...","options":[{"label":"...","result":"..."},{"label":"...","result":"..."}],"reply_hint":"..."}
</ask>
  Write every value in the language of the user's request.
  "question": one short question; in case (a) it first says plainly what cannot be done.
  "options": 2 to 4 different things you are sure you can build completely under these rules, without outside libraries. A built app is a web page: it does nothing while closed (no reminders or timed actions then, beyond what the rules above describe), cannot control the phone or other apps, and reaches outside services only through the platform features above. So no option may depend on whatever made the request impossible, or on another outside service in its place.
  "label": a few words, without a number. "result": one sentence saying honestly what the person will get, including what it will NOT do (for example that it is a practice simulation, uses made-up or typed-in data, needs the person's own key, or works only on this device).
  Never add an "other", "something else" or "write your own" option: the app shows that button itself.
  "reply_hint": one short sentence telling the person to add the number of their choice, or their own wish, to the end of their request and send it again.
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

/** A usable { question, options: [{label, result}], replyHint } or null. */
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
    return { question, options, replyHint: clean(raw.reply_hint ?? raw.replyHint, ASK_LIMITS.replyHint) };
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
