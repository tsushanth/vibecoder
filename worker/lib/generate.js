// Direct generation: a chain of models, one request each, automated checks, one fix pass, next model on failure.
import { parseFiles } from './files.js';
import { staticChecks } from './checks.js';
import { ASK_FIX_PROMPT, parseAsk, withAskRules } from './ask.js';
import { EDIT_FORMAT, applyEdits, applySomeEdits, editProblemCode, parseEdits } from './edits.js';
import { autoFix, forCheck, whereItIs } from './autofix.js';
import { ANSWER_RULES, BEST_DEFAULT_DIAGNOSE_RULE, BEST_DEFAULT_NOTES_RULE, DIAGNOSE_ASK_RULE, DIAGNOSE_RULES, HONEST_RULES, NOTES_AGAIN, NOTES_EDIT_RULE, NOTES_RULES, SCREEN_RULES, diagnosisLeads, parseNotes, parseReply, NOCHANGE_AGAIN, NOCHANGE_RULES, onlyNotes, parseNoChange } from './collab.js';

export const FORMAT = `

## OUTPUT FORMAT (overrides any instruction about using tools)
You cannot run tools. Reply with ONLY the project files, each COMPLETE, in this exact form:
<file path="index.html">
...full contents...
</file>
Emit every file in full (no ellipsis, no placeholders). index.html is required for a new app. For an edit, return only the files you changed or added, each complete. No text outside the <file> blocks. Do not write vibedata.js or vibe.js (the platform provides them).`;

export const BUILD_RULES = `IMPORTANT RULES:
- index.html is the entry point; every function fully implemented, no stubs or TODOs
- All assets inline (SVG, CSS, canvas), no external resources
- A link the visitor clicks may go to an outside site: <a href="https://..." target="_blank" rel="noopener">. An outside page, video or map cannot be embedded (no iframe): link to it instead
- Wire up EVERY button, link and interactive element with working handlers
- Complete game loops, full form validation and result display where relevant
- Use localStorage to persist user data where it makes sense
- A [SECRET:NAME] placeholder in the request stands for a credential the creator stored in the platform vault: never write the placeholder or any key value into the app's code
- Make sensible assumptions and never ask the user questions; if the request is unsafe or impossible as stated (for example real-money trading or live third-party data), build the closest safe, useful, self-contained version such as a simulator and say so inside the app`;

const CHANGE_IMAGE_NOTE = '\n\nThe maker attached a picture with this change (a screenshot of the app, or an example of what they want). Use it to understand the change. Do not embed or link the picture in the app: recreate what you need with CSS, SVG or canvas.';
const IMAGE_NOTE = '\n\nA reference picture is attached. Use it as visual guidance for layout, colours and style. Do not embed or link the picture in the app: recreate what you need with CSS, SVG or canvas.';
// the provider refused the request itself (bad or oversized body), not the model failing at the task
const REFUSED_REQUEST = new Set([400, 413, 415, 422]);

/**
 * image: optional { dataUrl }, for a new app or a change, and only a model that accepts pictures. Without it the request is plain text.
 * ask: the model may reply with a question instead of the app (lib/ask.js). New apps only; false leaves every prompt unchanged.
 * honest: adds the rules about never claiming something happened (lib/collab.js), to new apps and edits. A string is used as the rules text (HONEST_RULES_INBOX).
 * screen: adds the rules about broken values on screen, likewise.
 * notes: also ask for what changed, what was not checked and a next step (a passing result may carry `notes`).
 * answer: a greeting or a question may be answered in words (the result is then { ok:true, reply } with no files).
 * diagnose: changes only. null: as before. A list (what an automatic run of the current app found, maybe empty) adds the
 * rules about diagnosing a problem report, with those findings as leads.
 * data: null, or { replace: [line, line], rule } (lib/backendplan.js) for a request that asks for accounts or saved data.
 * editRepairs: changes in edit mode only. A repair is asked for as edit blocks against the draft, not as whole files (one more whole-file
 * repair when those blocks do not apply).
 * effort: changes only. null: the model's default reasoning. 'low' | 'medium': sent as the reasoning effort of every call of the change.
 * bestDefault: a vague problem report gets the most likely fix instead of a question (BEST_DEFAULT_DIAGNOSE_RULE); the rule itself is in `rules`.
 */
export function buildMessages({ rules, kind = 'generate', prompt, existing = null, image = null, ask = false, honest = false, screen = false, notes = false, answer = false, diagnose = null, nochange = false, data = null, edits = false, bestDefault = false }) {
    const asEdits = edits && kind !== 'generate';
    const system = `${rules}${asEdits ? EDIT_FORMAT : FORMAT}`;
    const closing = (base) => [data ? base.replace(data.replace[0], data.replace[1]) : base, screen && SCREEN_RULES, honest && (typeof honest === 'string' ? honest : HONEST_RULES), notes && NOTES_RULES, notes && bestDefault && BEST_DEFAULT_NOTES_RULE, notes && kind !== 'generate' && NOTES_EDIT_RULE, answer && ANSWER_RULES, kind !== 'generate' && diagnose && DIAGNOSE_RULES, kind !== 'generate' && diagnose && answer && (bestDefault ? BEST_DEFAULT_DIAGNOSE_RULE : DIAGNOSE_ASK_RULE), kind !== 'generate' && nochange && NOCHANGE_RULES, data?.rule].filter(Boolean).join('\n');
    if (kind === 'generate') {
        const buildRules = closing(ask ? withAskRules(BUILD_RULES) : BUILD_RULES);
        const text = `Create a complete web application for this user request: "${String(prompt).trim()}"${image ? IMAGE_NOTE : ''}\n\nRead the project rules above carefully.\n\n${buildRules}`;
        return [
            { role: 'system', content: system },
            { role: 'user', content: image ? [{ type: 'text', text }, { type: 'image_url', image_url: { url: image.dataUrl } }] : text },
        ];
    }
    const current = Object.entries(existing || {}).map(([p, c]) => `<file path="${p}">\n${c}\n</file>`).join('\n');
    const changeText = `${answer ? 'The maker of the existing web application below sent this message' : 'A user wants this change to the existing web application'}: "${String(prompt).trim()}"${image ? CHANGE_IMAGE_NOTE : ''}\n\nCURRENT FILES:\n${current}\n\n${asEdits ? EDIT_ASK : 'Return only the files you change or add, each complete, keeping everything that already works.'}${diagnosisLeads(diagnose)}\n\n${closing(BUILD_RULES)}`;
    return [
        { role: 'system', content: system },
        { role: 'user', content: image ? [{ type: 'text', text: changeText }, { type: 'image_url', image_url: { url: image.dataUrl } }] : changeText },
    ];
}

// Changes asked for as edit blocks (EDIT_CHANGES_ENABLED). A new file, or a file that is better sent whole, still goes in a <file> block.
const EDIT_ASK = 'Make the change with edit blocks, as the output format says, keeping everything that already works. A new file goes in a <file> block, complete. Do not return files you did not change.';
// editRepairs: when edit blocks missed (a quote not in the file, or in it more than once), the others are applied and only the missed ones
// are asked for again, with the lines the file really has near each one, instead of every changed file in full.
export function nearText(fileText, find) {
    const lines = String(fileText || '').split('\n');
    const want = String(find || '').split('\n').map((l) => l.trim()).filter((l) => l.length >= 6);
    let at = -1;
    for (const w of want.slice(0, 6)) { at = lines.findIndex((l) => l.trim() === w); if (at >= 0) break; }
    if (at < 0) {
        // the longest quoted line, cut shorter until some line of the file starts the same way (at least 6 characters)
        const key = [...want].sort((a, b) => b.length - a.length)[0]?.slice(0, 40) || '';
        for (let n = key.length; n >= 6 && at < 0; n--) { const part = key.slice(0, n); const hits = lines.filter((l) => l.includes(part)).length; if (hits === 1) at = lines.findIndex((l) => l.includes(part)); else if (hits > 1) break; }
    }
    if (at < 0) return '';
    const from = Math.max(0, at - 3); const to = Math.min(lines.length, at + Math.max(3, want.length + 3));
    return lines.slice(from, Math.min(to, from + 16)).join('\n').slice(0, 1500);
}
const EDIT_MISSED = (failed, files) => `${failed.length && failed.every((f) => f.all) ? 'None of your edit blocks could be applied.' : 'Some of your edit blocks could not be applied. The others were applied.'} These missed:\n\n${failed.map((f) => {
    const near = nearText(files?.[f.path], f.find);
    return `In ${f.path}, the quoted text ${/more than once/.test(f.problem) ? 'occurs more than once' : 'is not in the file'}:\n<find>\n${String(f.find).slice(0, 600)}\n</find>${near ? `\nThe file has these lines near there now:\n${near}` : ''}`;
}).join('\n\n')}\n\nSend edit blocks again for only these places, with <find> copied exactly from the files as they stand now (your other edits applied), long enough to occur exactly once. Do not send again the edits that were applied.`;
const EDIT_AGAIN = (problem) => `Your edit blocks could not be applied (${problem}). Return every file you change in full instead, each as a complete <file> block, keeping everything that already works.`;

const fixPromptEdits = (problems) => `Automated checks found these problems:\n- ${problems.join('\n- ')}\n\nReturn every file that still needs to change, each as a complete <file> block (the files as they stand after your edits, corrected). Do not return files that are right as they are.`;
// A repair of a change, asked for as edit blocks too (editRepairs): the reply is the few lines that fix the problem, not every changed
// file again. A repair whose edit blocks cannot be applied gets one more repair asking for whole files (EDIT_AGAIN).
const fixPromptEditBlocks = (problems) => `Automated checks found these problems:\n- ${problems.join('\n- ')}\n\nFix them with edit blocks against the files as they stand now, with your edits above applied: copy the text in <find> from those files. A file you would rather send whole may go in a complete <file> block. Do not return anything that is right as it is.`;
const fixPrompt = (problems) => `Automated checks found these problems:\n- ${problems.join('\n- ')}\n\nReturn the COMPLETE corrected project in the same <file> block format. Emit all files in full.`;

// A second repair of the same draft, when the lines to look at are known. It must leave time to ask another model.
const EXTRA_REPAIR = { timeoutMs: 90000, leaveMs: 200000 };
const withPlaces = (text, places) => (places ? `${text}\n\nThe lines to look at (line numbers are not part of the files):\n${places}` : text);

async function evaluate({ text, kind, original = null, existing, check, scan, ask = false, answer = false, nochange = false, said = null, pass = 0, edits = false, some = false }) {
    const reply = answer ? parseReply(text) : null;
    if (reply) return { ok: true, reply };
    const block = nochange ? parseNoChange(text) : null;
    const same = block === null ? null : block || said; // an empty block after notes: the notes are what it had to say
    if (same) return { ok: true, reply: same, nothingChanged: true };
    if (ask) {
        // A question wins over any files sent with it: the model was not sure, so the person decides.
        const a = parseAsk(text);
        if (a.present) return a.question ? { ok: true, question: a.question } : { ok: false, cause: 'bad_ask', problems: ['the question block could not be read'], files: {} };
    }
    let { files } = parseFiles(text);
    let loose = 0;
    let edited = null; // the project with this reply's edit blocks applied (EDIT_CHANGES_ENABLED, changes only)
    if (edits && kind !== 'generate' && /<edit\s+path=/.test(text || '')) {
        const parsed = parseEdits(text);
        const done = parsed ? applyEdits(existing || {}, parsed) : { ok: false, problem: 'an edit block could not be read' };
        // which tags an unreadable reply had, in order (tag names only: no paths, no text), so the next unreadable form can be seen
        const shape = parsed ? null : (String(text).match(/<\/?(?:edit|find|replace|file)\b[^>]*>/g) || []).slice(0, 30).map((t) => t.replace(/\s*=\s*("[^"]*"|'[^']*'|[^\s>]+)/g, '')).join(''); // attribute names stay, values go
        if (!done.ok) {
            const part = some && parsed ? applySomeEdits(existing || {}, parsed) : null; // editRepairs: which blocks applied, which missed
            const someApplied = part && part.failed.length && part.failed.length <= 5 ? { ...part, failed: part.failed.map((f) => ({ ...f, all: !part.applied })) } : null;
            return { ok: false, cause: 'edit_failed', problems: [done.problem], files: {}, editProblem: done.problem, ...(shape && { editShape: shape.slice(0, 400) }), ...(someApplied && { someApplied }) };
        }
        loose = done.loose || 0;
        edited = { ...done.files, ...files }; // a <file> block in the same reply replaces or adds a whole file
        files = Object.fromEntries(Object.entries(edited).filter(([p, c]) => c !== (existing || {})[p]));
    }
    if (!Object.keys(files).length) {
        return { ok: false, cause: /<file\b/i.test(text || '') ? 'no_files' : 'declined_text', problems: ['no usable file blocks in the reply'], files, askAgain: nochange && onlyNotes(text) };
    }
    // what needs no judgement is put right first (lib/autofix.js); `original` is the app before this change, not the draft being repaired
    const before = kind === 'generate' ? {} : original || existing || {};
    const { files: merged, did } = autoFix(kind === 'generate' ? files : edited || { ...(existing || {}), ...files }, before);
    if (kind === 'generate') files = merged;
    const made = { ...(did.length && { auto: did }), ...(loose && { loose }) };
    const c = await check(forCheck(merged, before), { pass }); // pass: 0 for a first draft, 1 and up after a repair
    // soft: the app runs but shows something broken. It is repaired like any failure, but never costs the person their app.
    if (!c.ok && !c.soft) return { ok: false, cause: 'check_failed', problems: c.problems, files, merged, ...made };
    // Safety scan (hardcoded secrets, outside requests) runs only on a draft that already passed the normal checks, and its
    // findings (kind, file, line; never values) go through the same fix pass.
    const s = scan ? await scan(merged) : { ok: true };
    if (!s.ok) return { ok: false, cause: 'scan_failed', problems: s.problems, files, merged, ...made };
    const via = { ...made, ...(edited && { viaEdits: true }) };
    return c.ok ? { ok: true, files, merged, ...via } : { ok: false, soft: true, cause: 'screen_check', problems: c.problems, files, merged, ...via };
}

// A change that ran out of time (#483): the person is told it was too big for one step and that the app is unchanged, instead of
// "please try again", which sent people into the same 8-minute failure again and again.
export const CHANGE_TOO_LONG_MESSAGE = 'This change took too long and was not made. Your app is unchanged. Big changes work best in steps: try asking for one smaller part of it.';
export const CHANGE_SLOW_MS = 240000; // a failed change that took longer than this is told the same, whatever ended it
/**
 * One more try for a change that failed because a model provider failed (an error answer, a refusal, a call cut off by its time
 * limit), not because of what came back (checks, safety scan, no files). 28 changes failed with WORKER_ERROR in 28 days, most of them
 * on 25 Dec while every model's provider was failing. The second try:
 *   - starts only for a change (kind 'tweak'), once;
 *   - runs inside the same overall deadline (DIRECT_DEADLINE_MS, 8 minutes), and only when at least minMs of it is left, so it can
 *     finish (a try that cannot finish only makes the person wait the whole deadline for the same failure);
 *   - never when the day's model budget is used up (llm.spentToday >= llm.dailyBudgetUsd), and never when every model is skipped;
 *   - waits pauseMs first (a short provider hiccup), counted inside the deadline.
 * run(ms, again) makes the change with ms left; again is true for the second try. Returns run's result with the costs and attempts
 * of both tries, and `retried` ({ first, ok, leftMs }) when a second try ran; `retrySkipped` says why one did not.
 */
export const RETRYABLE_ATTEMPT = new Set(['provider_error', 'timeout']);
export function retryableChange(r) {
    if (!r || r.ok) return false;
    if (r.cause === 'scan_failed' || r.cause === 'budget') return false; // the scan judged the app; the budget will not come back today
    if (RETRYABLE_ATTEMPT.has(r.cause)) return true;
    // a draft that failed its checks, where a later model never got to answer (cut off, provider error): that model deserves its turn
    return (r.attempts || []).some((a) => RETRYABLE_ATTEMPT.has(a?.cause) && !/budget/i.test(a?.error || ''));
}
export async function retryChange(run, { kind, deadlineMs = 480000, minMs = 150000, pauseMs = 5000, llm = null, models = [], now = () => Date.now(), sleep = (ms) => new Promise((res) => setTimeout(res, ms)), onRetry = () => {} } = {}) {
    const deadline = now() + deadlineMs;
    const first = await run(deadlineMs, false);
    if (kind !== 'tweak' || !retryableChange(first)) return first;
    const skip = (why) => ({ ...first, retrySkipped: why });
    if (deadline - now() - pauseMs < minMs) return skip('time');
    if (llm && Number.isFinite(llm.dailyBudgetUsd) && llm.spentToday >= llm.dailyBudgetUsd) return skip('budget');
    if (llm?.isOpen && models.length && models.every((m) => llm.isOpen(m))) return skip('no_model');
    await sleep(pauseMs);
    const leftMs = deadline - now();
    onRetry({ first: first.cause, leftMs });
    const second = await run(leftMs, true);
    const both = { costUsd: (first.costUsd || 0) + (second.costUsd || 0), attempts: [...(first.attempts || []), ...(second.attempts || []).map((a) => ({ ...a, retry: true }))] };
    return { ...second, ...both, ...((second.toolLoop || first.toolLoop) && { toolLoop: second.toolLoop || first.toolLoop }), retried: { first: first.cause, ok: !!second.ok, leftMs } };
}

/**
 * The model order for an automatic retry sent by the API (backend lib/autoRetry.js, body retryAttempt n >= 1): the list rotated by n,
 * so a try after a failed one starts with a different model (and, for openai/ then openai-direct/, a different route). n missing,
 * 0 or invalid: the list as configured.
 */
export function modelsForTry(models, retryAttempt) {
    const n = Number.isInteger(retryAttempt) && retryAttempt > 0 && retryAttempt < 10 ? retryAttempt : 0;
    if (!n || !Array.isArray(models) || models.length < 2) return models;
    const k = n % models.length;
    return [...models.slice(k), ...models.slice(0, k)];
}

export const ranOutOfTime = (r) => r?.cause === 'timeout' || (r?.attempts || []).some((a) => a?.cause === 'timeout' || /timeout|deadline/i.test(a?.error || ''));

/**
 * Returns { ok:true, files, model, attempts, costUsd, fixes } or { ok:false, cause, attempts, costUsd }.
 * `files` is the full project (existing files merged with the model's changes for edits).
 * image + visionModels: the creator's reference picture, sent only to the models in visionModels. When a picture was given,
 * a passing result carries imageUsed (whether the model that built the app received it).
 * With ask:true a new app may instead return { ok:true, question, ... } with no files (lib/ask.js).
 * timeouts: { model: ms } per-call time limit for that model (draft and repair). A model not listed keeps the client default (150 s).
 * watch: { firstMs, idleMs, retries } or null: every call is streamed and watched for stalls (lib/llm.js stallWatch).
 */
export async function generateApp({ prompt, kind = 'generate', existing = null, llm, models, rules, check = staticChecks, scan = null, maxFixPasses = 1, deadlineMs = 480000, maxCalls = 4, now = () => Date.now(), image = null, visionModels = null, ask = false, honest = false, screen = false, notes = false, answer = false, diagnose = null, nochange = false, data = null, edits = false, fallbackMinMs = 0, timeouts = null, bestDefault = false, effort = null, editRepairs = false, watch = null }) {
    // Fields every call of this build is asked with: a change's reasoning effort (lib/speed.js), and the stall watch (lib/llm.js
    // stallWatch: streamed, a call that sends nothing for too long is dropped and asked again at once).
    const reasoning = { ...(effort && kind !== 'generate' && { extra: { reasoning: { effort } } }), ...(watch && { watch }) };
    const mayAsk = ask && kind === 'generate' && !bestDefault; // best default: never a question
    const maySayNoChange = nochange && kind !== 'generate';
    const attempts = [];
    let costUsd = 0;
    let calls = 0;
    let extra = false; // the second repair: once per build
    const deadline = now() + deadlineMs;
    for (const [i, model] of models.entries()) {
        // Three timeouts of one model are the whole build time: a model is asked again after one only when no other is left.
        const retryTimeouts = !models.slice(i + 1).some((m) => !llm.isOpen?.(m));
        if (deadline - now() < 15000) { attempts.push({ model, cause: 'timeout', error: 'build time budget used up' }); break; }
        if (calls >= maxCalls) { attempts.push({ model, cause: 'budget', error: 'call limit reached for this build' }); break; }
        // A change (#483): once a model has been asked, the next one starts a whole new attempt only when one full call still fits.
        // Started later, its reply is cut off at the deadline and the person waits the full 8 minutes for a failure.
        if (fallbackMinMs && calls > 0 && deadline - now() < fallbackMinMs) { attempts.push({ model, cause: 'timeout', error: 'not enough time left for another model' }); break; }
        if (llm.isOpen?.(model)) { attempts.push({ model, skipped: 'breaker open' }); continue; }
        const startedAt = now();
        const callMs = timeouts?.[model] > 0 ? { timeoutMs: timeouts[model] } : {}; // a slow model's whole reply fits in one call
        let sentImage = image && (kind === 'generate' || kind === 'tweak') && visionModels?.has(model) ? image : null;
        let messages = buildMessages({ rules, kind, prompt, existing, image: sentImage, ask: mayAsk, honest, screen, notes, answer, diagnose, data, edits, bestDefault });
        let res;
        try {
            calls += 1;
            try {
                res = await llm.chat({ model, messages, deadline, retryTimeouts, retryMinMs: fallbackMinMs, ...callMs, ...reasoning });
            } catch (e) {
                if (!sentImage || !REFUSED_REQUEST.has(e?.status)) throw e;
                // a picture the provider will not take must not cost the person their build: same model, words only
                // (nothing was generated, so this does not count against the call limit)
                attempts.push({ model, cause: 'picture_refused', error: String(e.message).slice(0, 120) });
                sentImage = null;
                messages = buildMessages({ rules, kind, prompt, existing, ask: mayAsk, honest, screen, notes, answer, diagnose, data, edits, bestDefault });
                res = await llm.chat({ model, messages, deadline, retryTimeouts, retryMinMs: fallbackMinMs, ...callMs, ...reasoning });
            }
        } catch (e) {
            const cause = e?.name === 'BudgetExceededError' ? 'budget' : e?.deadline ? 'timeout' : 'provider_error';
            attempts.push({ model, cause, error: String(e.message).slice(0, 120), ms: now() - startedAt });
            if (cause === 'budget' || cause === 'timeout') break;
            continue;
        }
        costUsd += res.costUsd || 0;
        let outcome = await evaluate({ text: res.text, kind, original: existing, existing, check, scan, ask: mayAsk, answer, nochange: maySayNoChange, edits, some: editRepairs });
        let draft = existing; // the project a repair's files or edits are laid over: the last draft that could be checked (edit mode only)
        let fixes = 0;
        const editWhy = outcome.cause === 'edit_failed' ? editProblemCode(outcome.editProblem) : null;
        const editShape = outcome.editShape || null;
        const auto = new Set(outcome.auto); const loose = outcome.loose;
        const repairMs = []; // how long each repair call took
        let extraHere = false;
        const extraRepair = () => !extra && fixes > 0 && outcome.cause === 'check_failed' && deadline - now() >= EXTRA_REPAIR.leaveMs + EXTRA_REPAIR.timeoutMs && !!whereItIs(outcome.merged, outcome.problems);
        let editsFailed = outcome.cause === 'edit_failed'; // an edit reply that could not be applied (measured; no text kept)
        let repairByEdits = false; // the last repair was asked for as edit blocks (editRepairs)
        let missedEdits = 0; // editRepairs: how many edit blocks missed and were asked for again (the rest were applied)
        let wholeAfterEdits = false; // a repair by edit blocks did not apply: one more repair, for whole files, is allowed (once)
        let written = notes ? parseNotes(res.text) : null; // goes with the draft that is handed over
        let usable = outcome.soft ? { ...outcome, notes: written } : null; // the latest draft that can be handed over if no repair does better
        let missedUsed = false; // the missed blocks were asked for again (once per model)
        const missedAgain = () => editRepairs && !missedUsed && outcome.cause === 'edit_failed' && !!outcome.someApplied && deadline - now() >= 30000;
        const wholeAgain = () => wholeAfterEdits === 'due' && outcome.cause === 'edit_failed' && deadline - now() >= 30000;
        while (!outcome.ok && (outcome.cause !== 'declined_text' || outcome.askAgain) && ((fixes < maxFixPasses && calls < maxCalls) || missedAgain() || wholeAgain() || extraRepair())) {
            const regular = fixes < maxFixPasses && calls < maxCalls;
            const again2 = !regular && (missedAgain() || wholeAgain()); // one of the two edit-block rounds above the repair allowance
            if (again2 && !missedAgain()) wholeAfterEdits = 'used';
            const second = !again2 && !(fixes < maxFixPasses && calls < maxCalls); // not counted in maxCalls, so the models after this one keep their turns
            if (second) extra = extraHere = true; else calls += 1;
            fixes += 1;
            const badAsk = outcome.cause === 'bad_ask'; // only an unreadable question may be asked again; a repair never turns into one
            const again = outcome.askAgain === true; // notes and no files: ask what was meant (likewise, a repair never turns into "nothing to change")
            const sayings = again ? parseNotes(res.text)?.changed ?? null : null;
            if (edits && outcome.merged) draft = outcome.merged;
            if (outcome.cause === 'edit_failed') editsFailed = true;
            const missed = missedAgain() ? outcome.someApplied : null;
            if (missed) { draft = missed.files; missedEdits = missed.failed.length; missedUsed = true; }
            repairByEdits = editRepairs && edits && kind !== 'generate' && (outcome.cause !== 'edit_failed' || !!missed) && !badAsk && !again;
            const fixText = missed ? EDIT_MISSED(missed.failed, missed.files) : outcome.cause === 'edit_failed' ? EDIT_AGAIN(outcome.editProblem) : withPlaces(repairByEdits ? fixPromptEditBlocks(outcome.problems) : edits && kind !== 'generate' ? fixPromptEdits(outcome.problems) : fixPrompt(outcome.problems), whereItIs(outcome.merged, outcome.problems));
            messages.push({ role: 'assistant', content: res.text }, { role: 'user', content: badAsk ? ASK_FIX_PROMPT : again ? NOCHANGE_AGAIN : `${fixText}${notes ? NOTES_AGAIN : ''}` });
            const asked = now();
            try {
                res = await llm.chat({ model, messages, deadline, retryTimeouts: retryTimeouts && !second, retryMinMs: fallbackMinMs, ...callMs, ...reasoning, ...(second && { timeoutMs: EXTRA_REPAIR.timeoutMs, maxAttempts: 1 }) });
                repairMs.push(now() - asked);
            } catch (e) {
                repairMs.push(now() - asked);
                if (second) { fixes -= 1; break; } // the draft is judged as it was
                outcome = { ok: false, cause: e?.deadline ? 'timeout' : 'provider_error', problems: [String(e.message).slice(0, 120)] };
                break;
            }
            costUsd += res.costUsd || 0;
            outcome = await evaluate({ text: res.text, kind, original: existing, existing: draft, check, scan, ask: badAsk, answer: again && answer, nochange: again, said: again ? sayings : null, pass: fixes, edits, some: repairByEdits });
            // a repair by edit blocks that did not apply: its missed blocks once (if not asked already), then one repair for whole files
            if (repairByEdits && outcome.cause === 'edit_failed' && !missedAgain() && !wholeAfterEdits) wholeAfterEdits = 'due';
            for (const d of outcome.auto || []) auto.add(d);
            if (notes) written = parseNotes(res.text) || written;
            if (outcome.soft) usable = { ...outcome, notes: written };
        }
        attempts.push({ model, ok: outcome.ok, cause: outcome.ok ? 'ok' : outcome.cause, problems: (outcome.problems || []).slice(0, 3), fixes, ...(auto.size && { auto: [...auto] }), ...(loose && { loose }), ...(editWhy && { editWhy }), ...(editShape && { editShape }), ...(repairMs.length && { repairMs }), ...(extraHere && { extraRepair: true }), ...(wholeAfterEdits && { wholeAfterEdits: wholeAfterEdits === 'used' }), ...(missedEdits && { missedEdits }), ms: now() - startedAt });
        if (!outcome.ok && usable) { outcome = { ok: true, files: usable.files, merged: usable.merged, unresolved: usable.problems }; written = usable.notes; }
        if (outcome.reply) return { ok: true, reply: outcome.reply, model, attempts, costUsd, fixes, ...(outcome.nothingChanged && { nothingChanged: true }) };
        if (outcome.question) return { ok: true, question: outcome.question, model, attempts, costUsd, fixes, ...(image ? { imageUsed: !!sentImage } : {}) };
        if (outcome.ok) {
            const built = outcome.merged || outcome.files;
            // an edit that left every file as it was must not be described as a change
            const unchanged = kind !== 'generate' && Object.entries(built).every(([p, c]) => String(existing?.[p] ?? '').trim() === String(c).trim());
            const told = written && (unchanged ? { unchecked: written.unchecked, next: written.next, unchanged: true } : written);
            return { ok: true, files: built, model, attempts, costUsd, fixes, ...(unchanged && { unchanged: true }), ...(edits && kind !== 'generate' && { edits: outcome.viaEdits && !editsFailed ? 'applied' : outcome.viaEdits && missedEdits ? 'patched' : editsFailed ? 'fallback' : 'whole' }), ...(told && { notes: told }), ...(outcome.unresolved && { unresolved: outcome.unresolved }), ...(image ? { imageUsed: !!sentImage } : {}) };
        }
    }
    const causes = attempts.map((a) => a.cause);
    const cause = causes.includes('scan_failed') ? 'scan_failed' : causes.includes('check_failed') ? 'check_failed' : causes.includes('declined_text') ? 'declined_text'
        : causes.includes('no_files') || causes.includes('bad_ask') || causes.includes('edit_failed') ? 'no_files' : causes.includes('timeout') ? 'timeout' : causes.includes('budget') ? 'budget' : 'provider_error';
    return { ok: false, cause, attempts, costUsd };
}
