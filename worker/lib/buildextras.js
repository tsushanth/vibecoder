// The build-time pieces of shared apps, the maker's settings and the main-flow check, in one place so server.js needs only a few lines
// (the build server's server.js is its own copy and is patched by hand). Each piece has its own switch and does nothing without it:
//   SHARED_APPS_ENABLED  a request a whole group uses gets shared tables (lib/sharedapps.js, lib/backendplan.js)
//   APP_SLOTS_ENABLED    the maker's settings are constants; a WhatsApp shop's number and a poll's voter identity are asked for (lib/appslots.js)
//   FLOW_CHECK_ENABLED   the app's main action is tried in a headless browser and the notes say what happened (lib/flowcheck.js)
//   OPEN_QUESTIONS_ENABLED  for a client that can show them (open === true), nothing is asked before building: the build uses each
//                        open question's default and reports the questions it left open (lib/openquestions.js)
//   SELF_TEST_ENABLED    a new app is used at phone size (two visitors when shared), one repair on a failure, and a list of what passed,
//                        failed and could not be tried goes back with the result (lib/selftest.js); it replaces the flow check's note
import { analyzeNeeds } from './backendneeds.js';
import { sharedAppsOn } from './sharedapps.js';
import { appSlotsOn, detectSlots, mustAskQuestion, slotRules, slotProblems, addSampleNotice, withSlotNotes } from './appslots.js';
import { flowCheckOn, flowKind, flowCheck, withFlowNote, flowRecord } from './flowcheck.js';
import { parseSchemaFile, SCHEMA_FILE } from './dataschema.js';
import { openQuestionsOn, openQuestionRules, openQuestionsFor, createOpenQuestionsRecorder } from './openquestions.js';
import { selfTestOn, selfTestBuild, selfTestRecord } from './selftest.js';

export function extrasFlags(env = process.env) {
    return { shared: sharedAppsOn(env), slots: appSlotsOn(env), flow: flowCheckOn(env), openQuestions: openQuestionsOn(env), selfTest: selfTestOn(env) };
}

/**
 * kind: 'generate' or a change. words: the person's own words (scrubbed). ask: the client can show a question.
 * vibeOn/backendOn: the platform SDK and the backend rules (shared tables need both).
 * open: the client shows open questions after the build (body.openQuestions === true); used only with OPEN_QUESTIONS_ENABLED.
 */
export function createBuildExtras({ kind = 'generate', words = '', ask = false, open = false, vibeOn = false, backendOn = false, env = process.env, flowOptions = {} } = {}) {
    const flags = extrasFlags(env);
    const shared = flags.shared && vibeOn && backendOn;
    const isNew = kind === 'generate';
    const needs = shared ? analyzeNeeds(words, { group: true }) : null;
    const slots = flags.slots && isNew ? detectSlots(words, { group: needs?.scope === 'group' ? needs : null }) : null;
    // open questions: built with defaults and reported after the build, so nothing is asked before it (a new app only)
    const openMode = flags.openQuestions && open === true && isNew;
    const question = openMode ? null : mustAskQuestion(slots, { ask, kind });
    const recorder = openMode ? createOpenQuestionsRecorder() : null;
    const used = { slots: !!slots, flow: null, selfTest: null };
    const testing = flags.selfTest && isNew;
    let reported = null;
    return {
        slots,
        question,
        /** The model client, read for the <open_questions> block in open mode (unchanged otherwise). */
        wrapLlm: (llm) => (recorder ? recorder.wrapLlm(llm) : llm),
        /** { language, ids } for a finished build in open mode, else null. */
        openQuestions: () => {
            if (!openMode) return null;
            reported = openQuestionsFor(recorder.parsed, slots);
            return reported;
        },
        /** Extra options for createBackendPlan. */
        planOptions: { shared, ...(slots?.poll && { identity: slots.poll.identity }) },
        rules: (rules) => [rules, slots && slotRules(slots), openMode && openQuestionRules()].filter(Boolean).join('\n'),
        /** check(files, at) with the slot problems added to a first draft (soft: the draft works and ships if the repair does no better). */
        wrapCheck: (check) => (slots?.whatsapp ? async (files, at) => {
            const base = await check(files, at);
            const found = at?.pass === 0 ? slotProblems(files, slots) : [];
            if (!found.length) return base;
            return { ok: false, hasApp: true, problems: [...(base.ok ? [] : base.problems || []), ...found], ...((base.ok || base.soft) && { soft: true }) };
        } : check),
        finish: (files) => (slots ? addSampleNotice(files, slots) : files),
        /** runFiles: the files as the browser check runs them. Never throws. */
        async verify(files, runFiles) {
            if (!flags.flow || used.selfTest?.ran) return null;
            try {
                const parsed = typeof files?.[SCHEMA_FILE] === 'string' ? parseSchemaFile(files[SCHEMA_FILE]) : null;
                const spec = parsed?.ok ? parsed.spec : null;
                const kindOf = flowKind(files, { slots, spec });
                used.flow = await flowCheck(runFiles, { kind: kindOf, spec, expectNumber: slots?.whatsapp?.mode !== 'copy' ? slots?.whatsapp?.number : null, ...flowOptions });
            } catch (e) {
                used.flow = { kind: 'unknown', ran: false, passed: null, code: 'harness_error' };
            }
            return used.flow;
        },
        /** True when a new build gets the self-test (lib/selftest.js). */
        selfTestOn: testing,
        /**
         * The self-test of the finished files, with one repair when something failed. forRun(files): the files as the browser runs
         * them. repair: { llm, model, rules, prompt, check, scan } or null. Returns { files, report } (report null when off). Never throws.
         */
        async selfTest({ files, forRun, repair = null, run, maxMs } = {}) {
            if (!testing) return { files, report: null };
            try {
                const parsed = typeof files?.[SCHEMA_FILE] === 'string' ? parseSchemaFile(files[SCHEMA_FILE]) : null;
                const out = await selfTestBuild({ files, forRun, slots, spec: parsed?.ok ? parsed.spec : null, words, repair, ...(run && { run }), ...(maxMs && { maxMs }) });
                // the build model names the request's language in its <open_questions> block: more reliable than guessing from a few words
                const said = recorder?.parsed?.language;
                if (out.report && typeof said === 'string' && /^[a-z]{2}\b/.test(said)) out.report.lang = said.slice(0, 2);
                used.selfTest = out.report;
                return out;
            } catch {
                return { files, report: null };
            }
        },
        /** The build notes (only when the client asked for notes) with the slot sentences and the flow check's result. */
        notes: (notes) => {
            const start = notes || {};
            const withSlots = slots ? withSlotNotes(start, slots) : start;
            const out = used.flow ? withFlowNote(withSlots, used.flow, words) : withSlots;
            return Object.keys(out || {}).length ? out : notes;
        },
        record: () => ({ ...(reported && { openQuestions: reported.ids }), ...(used.flow && { flow: flowRecord(used.flow) }), ...(used.selfTest && { selfTest: selfTestRecord(used.selfTest) }), ...(slots?.whatsapp && { whatsapp: slots.whatsapp.mode }), ...(slots?.poll && { voters: slots.poll.identity }) }),
    };
}
