// What became of the last change asked for on each project, so a client that was closed while it ran can find out when it comes back:
// still running, applied (with the builder's notes), answered in words, or failed. The words themselves are not kept here, only
// their hash, which is enough to say "this is about the change you sent". In memory on one machine, like lib/tweakGuard.js: after a
// restart the answer is "unknown" and the client looks at the version history instead.
import { createHash } from 'node:crypto';

export const CHANGE_TTL_MS = 24 * 60 * 60 * 1000;
const MAX_ENTRIES = 5000;

const hashOf = (words) => createHash('sha256').update(String(words ?? '').trim()).digest('hex');

export function createChangeLog({ now = () => Date.now(), ttlMs = CHANGE_TTL_MS, maxEntries = MAX_ENTRIES } = {}) {
    const latest = new Map(); // projectId -> { hash, state, at, notes?, reply? }

    /** A change started. Returns how to say what became of it; a later change of the same project takes over. */
    function started(projectId, words) {
        const entry = { hash: hashOf(words), state: 'running', at: now() };
        latest.delete(projectId);
        while (latest.size >= maxEntries) latest.delete(latest.keys().next().value);
        latest.set(projectId, entry);
        const settle = (state, extra = {}) => {
            if (latest.get(projectId) !== entry || entry.state !== 'running') return; // the first word on how it ended stands
            Object.assign(entry, { state, at: now(), ...extra });
        };
        return {
            applied: (notes) => settle(notes?.unchanged ? 'unchanged' : 'applied', notes ? { notes } : {}),
            answered: (reply) => settle('answered', { reply }),
            failed: () => settle('failed'),
        };
    }

    /** { state: running | applied | unchanged | answered | failed, notes?, reply? } for these words, or { state: 'unknown' }. */
    function read(projectId, words) {
        const e = latest.get(projectId);
        if (e && now() - e.at >= ttlMs) latest.delete(projectId);
        else if (e && e.hash === hashOf(words)) return { state: e.state, ...(e.notes && { notes: e.notes }), ...(e.reply && { reply: e.reply }) };
        return { state: 'unknown' };
    }

    return { started, read, size: () => latest.size };
}
