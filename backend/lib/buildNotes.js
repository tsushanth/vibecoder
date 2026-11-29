// What the creator is told, in the build result, about what the finished app does not do (data stays on this phone, no push, no email to
// other people, only your own entries are shown, everything posted is public). The worker writes the codes and the text (the same words the
// app itself shows, in the language of the request); this keeps only known codes and short plain text, so nothing else can ride along.
export const NOTE_CODES = ['device', 'push', 'messaging', 'public', 'ownonly'];
const MAX_NOTES = 5;
const MAX_TEXT = 300;

export function cleanNotes(notes) {
    if (!Array.isArray(notes)) return [];
    const seen = new Set();
    const out = [];
    for (const n of notes) {
        if (out.length >= MAX_NOTES) break;
        if (!n || typeof n !== 'object' || typeof n.code !== 'string' || typeof n.text !== 'string') continue;
        if (!NOTE_CODES.includes(n.code) || seen.has(n.code)) continue;
        const text = n.text.replace(/<[^>]*>/g, '').replace(/[<>]/g, '').trim().slice(0, MAX_TEXT);
        if (!text) continue;
        seen.add(n.code);
        out.push({ code: n.code, text });
    }
    return out;
}

/** `{ notes }` to spread into a result event, or `{}` when there is nothing to say. */
export function resultNotes(notes) {
    const clean = cleanNotes(notes);
    return clean.length ? { notes: clean } : {};
}

import { HONESTY_FINDING_IDS, BACKEND_MODES, SMOKE_RESULTS } from './appEvents.js';

/** The known detector ids in a worker report, in a fixed order. */
export const cleanFindings = (v) => (Array.isArray(v) ? HONESTY_FINDING_IDS.filter((id) => v.includes(id)) : []);

/**
 * What a worker result or callback says about the finished app, as event props: backend_mode, smoke, uses_platform, needs_backend, findings
 * (codes and booleans only; appEvents allow-lists them again). Used for the build_ready event on both the stream and the callback path.
 */
export function buildMeasures(body) {
    if (!body || typeof body !== 'object') return {};
    const out = {};
    if (BACKEND_MODES.includes(body.capability)) out.backend_mode = body.capability;
    if (SMOKE_RESULTS.includes(body.smoke)) out.smoke = body.smoke;
    if (typeof body.usesPlatform === 'boolean') out.uses_platform = body.usesPlatform;
    if (typeof body.needsBackend === 'boolean') out.needs_backend = body.needsBackend;
    const findings = cleanFindings(body.findings);
    if (findings.length) out.findings = findings;
    return out;
}

let notesWarned = false;
export const _resetNotesWarning = () => { notesWarned = false; };
/**
 * Keeps the notes with the project (projects.build_notes, migration 20261129000000), best effort: nothing to say writes nothing, a missing
 * column warns once, and nothing here can throw into a route. Returns whether a row was written.
 */
export async function saveBuildNotes(supabase, projectId, notes) {
    const clean = cleanNotes(notes);
    if (!clean.length || !projectId) return false;
    try {
        const { error } = await supabase.from('projects').update({ build_notes: clean }).eq('id', projectId);
        if (!error) return true;
        const missing = error.code === '42703' || error.code === 'PGRST204' || /build_notes/.test(String(error.message || ''));
        if (!missing || !notesWarned) { if (missing) notesWarned = true; console.warn(missing ? '[build-notes] projects.build_notes is not available (migration not applied?); notes are not being stored' : `[build-notes] could not store notes: ${String(error.code || '').slice(0, 20)}`); }
    } catch { /* never break a build */ }
    return false;
}
