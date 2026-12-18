// The self-test of a new app (worker/lib/selftest.js): the build server opened the app at phone size, used it (two visitors when it
// is shared), tried one repair when something failed, and listed what it could not try. The worker sends codes only; this module
// keeps a fixed shape of them (projects.build_check.selfTest) and writes the sentences in the person's language from
// lib/selfTestStrings.json (74 languages; English by hand, the others machine-translated, see its "note").
//
// Language: the request's own language when the build server could tell it, else the language the client asks in (?lang, body,
// x-app-language, Accept-Language), else English. Nothing is called tested unless its code says it ran.
// Off unless SELF_TEST_ENABLED is exactly "true": then nothing is stored and nothing is sent.
import { readFileSync } from 'node:fs';
import { refusalLang, langFromRequest } from './refusalI18n.js';

export const selfTestOn = (env = process.env) => env.SELF_TEST_ENABLED === 'true';

const CATALOGUE = (() => { try { return JSON.parse(readFileSync(new URL('./selfTestStrings.json', import.meta.url), 'utf8')); } catch { return { langs: {}, machine: [] }; } })();
export const SELF_TEST_LANGS = Object.freeze(Object.keys(CATALOGUE.langs || {}));
const MACHINE = new Set(CATALOGUE.machine || []);

export const STATUSES = Object.freeze(['passed', 'failed', 'repaired', 'not_repaired', 'not_tested']);
const ITEM_IDS = Object.freeze(['opens', 'fits', 'main', 'second']);
const KINDS = new Set(['persist', 'shared', 'whatsapp', 'controls']);
const ITEM_CODES = new Set([
    'opens_ok', 'fits_phone', 'kept_after_reload', 'toggle_kept', 'delete_kept', 'second_visitor_sees', 'both_ways', 'whatsapp_link_ok', 'cart_changes', 'controls_respond', 'second_control_responds',
    'page_error', 'blank_screen', 'too_wide', 'lost_after_reload', 'toggle_lost', 'delete_lost', 'added_privately', 'second_visitor_not_shown', 'second_visitor_not_fetched', 'first_not_shown', 'first_not_fetched', 'whatsapp_wrong_number', 'whatsapp_no_text', 'error_on_press',
    'no_add_button', 'form_not_completed', 'entry_not_shown', 'needs_ai_reply', 'nothing_added', 'second_not_added', 'second_not_tried', 'no_whatsapp_link', 'cart_not_seen', 'nothing_to_press', 'no_visible_change', 'no_second_action', 'toggle_no_change', 'delete_no_change', 'no_second_control', 'not_reached',
]);
export const UNTESTED = Object.freeze(['email_codes', 'google_signin', 'payments', 'whatsapp_delivery', 'notifications', 'ai_replies', 'outside_data', 'device_features', 'later_jobs', 'real_phones', 'maker_inbox', 'file_uploads', 'email_or_sms']);
const REPAIRS = new Set(['adopted', 'no_change', 'rejected_edits', 'rejected_checks', 'rejected_unproven', 'rejected_worse', 'rejected_not_better', 'provider_error', 'no_time', 'unavailable']);
// codes that share one sentence
const SAME = { toggle_no_change: 'no_second_action', delete_no_change: 'no_second_action', no_second_control: 'no_second_action', second_not_tried: 'second_not_added' };

/** The stored shape of a worker report, or null when it is not one. Only known codes and statuses survive. */
export function normalizeSelfTest(raw) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw) || typeof raw.ran !== 'boolean') return null;
    const items = [];
    for (const i of Array.isArray(raw.items) ? raw.items : []) {
        if (!i || !ITEM_IDS.includes(i.id) || !STATUSES.includes(i.status) || !ITEM_CODES.has(i.code) || items.some((x) => x.id === i.id)) continue;
        const number = typeof i.number === 'string' && /^\d{6,15}$/.test(i.number) ? i.number : null;
        const was = typeof i.was === 'string' && ITEM_CODES.has(i.was) ? i.was : null;
        items.push({ id: i.id, status: i.status, code: i.code, ...(number && { number }), ...(was && { was }) });
    }
    if (raw.ran && !items.length) return null;
    const untested = [...new Set((Array.isArray(raw.untested) ? raw.untested : []).filter((u) => UNTESTED.includes(u)))];
    const lang = refusalLang(typeof raw.lang === 'string' ? raw.lang : '');
    return {
        v: 1, ran: raw.ran, kind: KINDS.has(raw.kind) ? raw.kind : null, items: ITEM_IDS.map((id) => items.find((x) => x.id === id)).filter(Boolean), untested,
        ...(lang && { lang }), ...(REPAIRS.has(raw.repair) && { repair: raw.repair }),
    };
}

const strings = (lang) => CATALOGUE.langs?.[lang] || null;
const fill = (s, vars) => String(s || '').replace(/\{(\w+)\}/g, (_, k) => (vars[k] ?? ''));

/** The language the sentences are written in: the request's (from the report), else the client's, else English. */
export function selfTestLanguage(report, req) {
    const own = report?.lang && strings(report.lang) ? report.lang : null;
    if (own) return own;
    // the request's own language, else the client's (a chat bot sends its chat language as ?locale=)
    const asked = langFromRequest(req) || refusalLang(typeof req?.query?.locale === 'string' ? req.query.locale : '');
    return asked && strings(asked) ? asked : 'en';
}

/**
 * The sentences, in `lang`. Returns { lang, machine, ran, tested: [{status, text}], failed: [{status, text}], untested: [text] }.
 *   tested:   items that passed, and failed items the repair fixed ("Fixed automatically: ...")
 *   failed:   items that failed (with "An automatic fix was tried and did not work." when it was tried)
 *   untested: steps that could not be tried, then what the app uses that a test cannot reach (real emails, payments, ...)
 */
export function renderSelfTest(report, lang = 'en') {
    const t = strings(lang) || strings('en') || {};
    const en = strings('en') || {};
    const say = (code, vars = {}) => fill(t[SAME[code] || code] || en[SAME[code] || code], vars);
    const out = { lang: strings(lang) ? lang : 'en', machine: MACHINE.has(lang), ran: !!report?.ran, tested: [], failed: [], untested: [] };
    if (!report?.ran) {
        out.untested.push(say('not_run'));
        return out;
    }
    for (const i of report.items || []) {
        const vars = { number: i.number || '' };
        if (i.status === 'passed') out.tested.push({ status: 'passed', text: say(i.code, vars) });
        else if (i.status === 'repaired') out.tested.push({ status: 'repaired', text: fill(t.repaired || en.repaired, { text: say(i.was || i.code, vars) }) });
        else if (i.status === 'failed') out.failed.push({ status: 'failed', text: say(i.code, vars) });
        else if (i.status === 'not_repaired') out.failed.push({ status: 'not_repaired', text: fill(t.not_repaired || en.not_repaired, { text: say(i.code, vars) }).trim() });
        else out.untested.push(say(i.code, vars));
    }
    for (const u of report.untested || []) out.untested.push(say(u));
    return out;
}

/** The payload a client that shows the list gets: the sentences plus the headings, in one language. */
export function selfTestPayload(report, req) {
    if (!report) return null;
    const lang = selfTestLanguage(report, req);
    const r = renderSelfTest(report, lang);
    const t = strings(r.lang) || {};
    return { ...r, headings: { tested: t.heading_tested, failed: t.heading_failed, untested: t.heading_untested } };
}

/** One paragraph for clients that only show the builder's notes (older apps): put before notes.unchecked. */
export function selfTestText(report, lang = 'en') {
    const r = renderSelfTest(report, lang);
    const t = strings(r.lang) || strings('en') || {};
    const part = (heading, list) => (list.length ? `${heading}: ${list.join(' ')}` : '');
    return [part(t.heading_tested, r.tested.map((x) => x.text)), part(t.heading_failed, r.failed.map((x) => x.text)), part(t.heading_untested, r.untested)].filter(Boolean).join(' ');
}

/** Notes for a client that cannot show the list: the self-test paragraph first in "unchecked" (the API keeps notes short, so it leads). */
export function notesWithSelfTest(notes, report, lang) {
    if (!report || !notes) return notes;
    const text = selfTestText(report, lang);
    if (!text) return notes;
    return { ...notes, unchecked: [text, notes.unchecked].filter(Boolean).join(' ') };
}
