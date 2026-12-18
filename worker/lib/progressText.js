// Plain-language progress lines that name what this app is, in the language of the request ("Setting up the menu and the
// WhatsApp order…" instead of "Writing your app"). One line per REAL stage (lib/buildStage.js: generating, checking, repairing):
// the stage still changes only when the build does; the line only says, for this app, what that stage is doing.
//
// One small model call per build, started with the build and run beside it: it never delays, blocks or fails the build. Until the
// reply arrives (or when it fails, is late or unreadable) every event carries the generic text it always had. The call does not
// count against the build model's breaker and is tried once.
//
// Off unless PROGRESS_TEXT_ENABLED is exactly "true". Model: PROGRESS_TEXT_MODEL, else the first build model.
import { scrubSecrets } from './scrub.js';
import { createStageTracker, postStage, stageStatus } from './buildStage.js';

export const progressTextOn = (env = process.env) => env.PROGRESS_TEXT_ENABLED === 'true';

export const LINE_MAX = 90;
const STAGES = ['generating', 'checking', 'repairing'];
const ANSWERS_MARK = 'Before building, the person was asked and answered.';

/** One short plain line, or null. No links, markup, quotes around it or control characters; cut on code points. */
export function cleanLine(v, max = LINE_MAX) {
    if (typeof v !== 'string') return null;
    let s = v
        .replace(/https?:\/\/\S+|www\.\S+/gi, ' ')
        .replace(/<[^>]{0,200}>/g, ' ')
        .replace(/[*_`#>|]+/g, '')
        .replace(/[\u0000-\u001f\u007f‪-‮⁦-⁩]+/g, ' ')
        .replace(/\s+/g, ' ')
        .trim()
        .replace(/^["'“”«»„]+|["'“”«»„]+$/g, '')
        .trim();
    if (!/[\p{L}\p{N}]/u.test(s)) return null;
    const chars = Array.from(s);
    if (chars.length > max) s = `${chars.slice(0, max - 1).join('').trimEnd()}…`;
    return s;
}

/** The model's reply -> { generating, checking?, repairing? } of clean lines, or null (the generating line is required). */
export function parseLines(text) {
    if (typeof text !== 'string') return null;
    const from = text.indexOf('{');
    const to = text.lastIndexOf('}');
    if (from === -1 || to <= from) return null;
    let raw;
    try { raw = JSON.parse(text.slice(from, to + 1)); } catch { return null; }
    if (!raw || typeof raw !== 'object') return null;
    const out = {};
    for (const k of STAGES) {
        const line = cleanLine(raw[k]);
        if (line) out[k] = line;
    }
    return out.generating ? out : null;
}

/** The person's own words for the call: answers to an earlier question dropped (they are English), secrets scrubbed, bounded. */
export function requestWords(words) {
    let s = String(words ?? '');
    const at = s.indexOf(ANSWERS_MARK);
    if (at !== -1) s = s.slice(0, at);
    s = scrubSecrets(s).text.trim();
    return Array.from(s).slice(0, 1500).join('');
}

export function progressMessages(words, { change = false } = {}) {
    const what = change ? 'a change to an existing app that a person asked for' : 'a new app that a person asked for';
    const system = `You write the progress lines a person sees while an app builder works on ${what}. Reply with ONLY this JSON:
{"generating":"...","checking":"...","repairing":"..."}
- Write every line in the same language as the request (the person's own words below), in plain everyday words, no technical terms (no HTML, code, files, database, API).
- Each line is one short sentence fragment, at most 70 characters, ending with "…". No quotes, no emoji, no links.
- Name what is specific to THIS app: its main parts and its main action (for example "Setting up the menu, the cart and the WhatsApp order…").
- "generating": what is being built right now${change ? ' (the change being made)' : ''}.
- "checking": the ${change ? 'changed ' : ''}app is being opened in a test browser and checked. Name only the app itself, not which of its features are tried (for example "Opening the shop in a test browser to check it…"). Never claim a result.
- "repairing": problems the check found are being fixed in this app (for example "Fixing what the check found in the shop…").
- Never claim that something works, was tested, was sent or was saved. Never promise features the request does not mention.`;
    return [
        { role: 'system', content: system },
        { role: 'user', content: `The request, in the person's own words:\n"""\n${words}\n"""` },
    ];
}

/**
 * Starts the call. lineFor(stage) is the line for a stage once the reply is in (null before, and for good on any failure).
 * onReady runs once when usable lines arrive, unless stop() was called first. done resolves when the call has ended; never rejects.
 */
export function createProgressText({ llm, models = [], model = null, words = '', change = false, timeoutMs = 12000, onReady = null, now = () => Date.now() } = {}) {
    const t0 = now();
    let lines = null;
    let stopped = false;
    const rec = { ok: false, ms: null, costUsd: 0, model: null, why: null };
    const pick = model || models.find((m) => !llm?.isOpen?.(m)) || models[0] || null;
    const text = requestWords(words);
    const done = (async () => {
        if (!llm || typeof llm.chat !== 'function' || !pick || !text) { rec.why = 'not_started'; return; }
        rec.model = pick;
        try {
            const r = await llm.chat({
                model: pick,
                messages: progressMessages(text, { change }),
                maxTokens: 500,
                temperature: 0.3,
                timeoutMs,
                maxAttempts: 1,
                breaker: false,
                retryTimeouts: false,
                extra: { reasoning: { effort: 'low', exclude: true } },
            });
            rec.costUsd = Number(r?.costUsd) || 0;
            rec.ms = now() - t0;
            const parsed = parseLines(r?.text);
            if (!parsed) { rec.why = 'unreadable'; return; }
            if (stopped) { rec.why = 'late'; return; }
            lines = parsed;
            rec.ok = true;
            try { onReady?.(lines); } catch { /* reporting never breaks a build */ }
        } catch (e) {
            rec.ms = now() - t0;
            rec.costUsd = Number(e?.costUsd) || 0;
            rec.why = String(e?.message || 'error').slice(0, 60);
        }
    })();
    return {
        done,
        lineFor: (stage) => (lines && !stopped && STAGES.includes(stage) ? lines[stage] || null : null),
        stop: () => { stopped = true; },
        record: () => ({ ...rec }),
    };
}

/**
 * A build's stage tracker (lib/buildStage.js) whose events also carry the app's own line. Same interface as createStageTracker,
 * plus `text` (the progress-text handle) and stop().
 *   sse(event)   writes a status event on the build's stream (null when the build is not streamed)
 *   progressUrl  the API's progress route (null when there is none); each stage, and the line once it arrives, is posted there
 * With enabled false: no call, and exactly the events of before.
 */
export function createStageReporter({ enabled = false, change = false, words = '', llm = null, models = [], model = null, sse = null, progressUrl = null, secret = '', requestId = '', fetchImpl = globalThis.fetch, log = console.log, timeoutMs } = {}) {
    let text = null;
    const tracker = createStageTracker((stage, seq) => {
        const line = text ? text.lineFor(stage) : null;
        log(`[${requestId}] stage ${stage}${line ? ' (app line)' : ''}`);
        if (sse) { try { sse(stageStatus(stage, { change, text: line })); } catch { /* the client went away */ } }
        if (progressUrl) postStage({ url: progressUrl, secret, stage, seq, text: line, fetchImpl });
    });
    text = enabled
        ? createProgressText({ llm, models, model, words, change, timeoutMs, onReady: () => { if (tracker.stage) tracker.refresh(); } })
        : { done: Promise.resolve(), lineFor: () => null, stop: () => {}, record: () => ({ ok: false, why: 'off' }) };
    if (enabled) {
        text.done.then(() => {
            const r = text.record();
            log(`[${requestId}] progress text ${r.ok ? 'ready' : `none (${r.why})`} in ${r.ms ?? '-'}ms, $${(r.costUsd || 0).toFixed(5)}${r.model ? ` ${r.model}` : ''}`);
        });
    }
    return {
        get stage() { return tracker.stage; },
        generating: tracker.generating,
        wrapCheck: tracker.wrapCheck,
        wrapLlm: tracker.wrapLlm,
        refresh: tracker.refresh,
        text,
        stop: () => text.stop(),
    };
}
