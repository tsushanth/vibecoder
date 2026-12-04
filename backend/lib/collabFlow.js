// "Behave like a collaborator": what the API adds around a build for clients that can show it. Every part has its own switch and
// needs the client to say it can show the result, so installed apps get exactly what they got before.
//
//   BUILD_NOTES_ENABLED="true"  + capability "notes":  after a build or change, what changed, what was not checked, a next step.
//   ANSWERS_ENABLED="true"      + capability "answer": a greeting or a question is answered in words. Nothing is built, and the
//                               answer does not count against the person's daily builds or an app's changes.
import { createWindowLimiter } from './rateWindow.js';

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

export const REPLY_TTL_MS = 60 * 60 * 1000;
export const REPLY_MAX = 1200;
export const FREE_ANSWERS_PER_DAY = 20; // after this many, messages are builds again (and counted), so free answers cannot be farmed

export const cleanReply = (v) => cleanText(v, REPLY_MAX) || null;

/**
 * Who may be answered, and giving back what the answer had reserved. In memory on one machine: after a restart the worst case is
 * one answer counted as a build.
 */
export function createAnswerLedger({ now = () => Date.now(), perDay = FREE_ANSWERS_PER_DAY } = {}) {
    const given = createWindowLimiter({ windowMs: 24 * 60 * 60 * 1000, max: perDay, now });
    const holds = createTtlStore({ ttlMs: REPLY_TTL_MS, now });   // projectId -> give back the daily build that was reserved
    const replies = createTtlStore({ ttlMs: REPLY_TTL_MS, now }); // projectId -> { userId, text, startedAt }
    return {
        may(req, userId, env = process.env) { return env.ANSWERS_ENABLED === 'true' && clientCan(req, 'answer') && Boolean(userId) && given.count(String(userId)) < perDay; },
        hold(projectId, release) { if (release) holds.set(projectId, release); },
        count(userId) { given.hit(String(userId)); },
        async giveBack(projectId) {
            const release = holds.get(projectId);
            holds.delete(projectId);
            if (release) { try { await release(); } catch { /* one extra counted build at worst */ } }
        },
        keep(projectId, reply) { replies.set(projectId, reply); },
        read: (projectId) => replies.get(projectId),
    };
}
