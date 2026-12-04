// "Behave like a collaborator": what the API adds around a build for clients that can show it. Every part has its own switch and
// needs the client to say it can show the result, so installed apps get exactly what they got before.
//
//   BUILD_NOTES_ENABLED="true"  + capability "notes":  after a build or change, what changed, what was not checked, a next step.

export const NOTES_TTL_MS = 60 * 60 * 1000;
const NOTE_KEYS = ['changed', 'unchecked', 'next'];
const NOTE_MAX = 400;

/** A client says what it can show with body capabilities: [...] on writes and ?name=1 on reads. */
export const clientCan = (req, name) => (Array.isArray(req?.body?.capabilities) && req.body.capabilities.includes(name)) || req?.query?.[name] === '1';

export const mayNote = (req, env = process.env) => env.BUILD_NOTES_ENABLED === 'true' && clientCan(req, 'notes');

/** Model text shown to the person: one line, no control characters, no links, bounded. */
export function cleanText(v, max) {
    if (typeof v !== 'string') return '';
    const s = v.replace(/https?:\/\/\S+/gi, '').replace(/[\u0000-\u001f\u007f‪-‮⁦-⁩]+/g, ' ').replace(/\s+/g, ' ').trim();
    const chars = Array.from(s);
    return chars.length <= max ? s : `${chars.slice(0, max - 1).join('')}…`;
}

/** The worker's notes, checked again here: { changed?, unchecked?, next?, unchanged? } or null. */
export function normalizeNotes(raw) {
    if (!raw || typeof raw !== 'object') return null;
    const out = Object.fromEntries(NOTE_KEYS.map((k) => [k, cleanText(raw[k], NOTE_MAX)]).filter(([, v]) => v));
    if (!Object.keys(out).length) return null;
    if (raw.unchanged === true) { delete out.changed; out.unchanged = true; }
    return out;
}

/** A small in-memory store with a time limit, for what a callback brings and the client reads on its next poll. */
export function createTtlStore({ ttlMs, max = 5000, now = () => Date.now() }) {
    const entries = new Map();
    const live = (key) => {
        const e = entries.get(key);
        if (e && now() - e.at >= ttlMs) { entries.delete(key); return null; }
        return e || null;
    };
    return {
        set(key, value) {
            entries.delete(key);
            while (entries.size >= max) entries.delete(entries.keys().next().value);
            entries.set(key, { at: now(), value });
        },
        get: (key) => live(key)?.value ?? null,
        delete: (key) => { entries.delete(key); },
        size: () => entries.size,
    };
}
