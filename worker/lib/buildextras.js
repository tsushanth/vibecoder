// The build-time pieces of shared apps, the maker's settings and the main-flow check, in one place so server.js needs only a few lines
// (the build server's server.js is its own copy and is patched by hand). Each piece has its own switch and does nothing without it:
//   SHARED_APPS_ENABLED  a request a whole group uses gets shared tables (lib/sharedapps.js, lib/backendplan.js)
//   APP_SLOTS_ENABLED    the maker's settings are constants; a WhatsApp shop's number and a poll's voter identity are asked for (lib/appslots.js)
//   FLOW_CHECK_ENABLED   the app's main action is tried in a headless browser and the notes say what happened (lib/flowcheck.js)
import { analyzeNeeds } from './backendneeds.js';
import { sharedAppsOn } from './sharedapps.js';
import { appSlotsOn, detectSlots, mustAskQuestion, slotRules, slotProblems, addSampleNotice, withSlotNotes } from './appslots.js';
import { flowCheckOn, flowKind, flowCheck, withFlowNote, flowRecord } from './flowcheck.js';
import { parseSchemaFile, SCHEMA_FILE } from './dataschema.js';

export function extrasFlags(env = process.env) {
    return { shared: sharedAppsOn(env), slots: appSlotsOn(env), flow: flowCheckOn(env) };
}

/**
 * kind: 'generate' or a change. words: the person's own words (scrubbed). ask: the client can show a question.
 * vibeOn/backendOn: the platform SDK and the backend rules (shared tables need both).
 */
export function createBuildExtras({ kind = 'generate', words = '', ask = false, vibeOn = false, backendOn = false, env = process.env, flowOptions = {} } = {}) {
    const flags = extrasFlags(env);
    const shared = flags.shared && vibeOn && backendOn;
    const isNew = kind === 'generate';
    const needs = shared ? analyzeNeeds(words, { group: true }) : null;
    const slots = flags.slots && isNew ? detectSlots(words, { group: needs?.scope === 'group' ? needs : null }) : null;
    const question = mustAskQuestion(slots, { ask, kind });
    const used = { slots: !!slots, flow: null };
    return {
        slots,
        question,
        /** Extra options for createBackendPlan. */
        planOptions: { shared, ...(slots?.poll && { identity: slots.poll.identity }) },
        rules: (rules) => (slots ? `${rules}\n${slotRules(slots)}` : rules),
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
            if (!flags.flow) return null;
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
        /** The build notes (only when the client asked for notes) with the slot sentences and the flow check's result. */
        notes: (notes) => {
            const start = notes || {};
            const withSlots = slots ? withSlotNotes(start, slots) : start;
            const out = used.flow ? withFlowNote(withSlots, used.flow, words) : withSlots;
            return Object.keys(out || {}).length ? out : notes;
        },
        record: () => ({ ...(used.flow && { flow: flowRecord(used.flow) }), ...(slots?.whatsapp && { whatsapp: slots.whatsapp.mode }), ...(slots?.poll && { voters: slots.poll.identity }) }),
    };
}
