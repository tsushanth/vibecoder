// In-memory stand-ins for what the Slack and Google Chat apps talk to: the database, the build pipeline and the event sink.
import { randomUUID } from 'node:crypto';
import { makeBuilder } from './supabaseStub.mjs';

const eq = (q, col) => q.filters.find((f) => f[0] === 'eq' && f[1] === col)?.[2];

/** Understands exactly the queries lib/chatapps/store.js makes. `missing: true` answers every chat table with "does not exist". */
export function fakeChatDb({ users = [], projects = [], missing = false } = {}) {
    const t = { users: [...users], projects: [...projects], chat_identities: [], chat_app_threads: [], chat_app_active: [] };
    const writes = []; // every payload written, to check that no message text is stored
    const handler = (q) => {
        if (q.payload) writes.push({ table: q.table, op: q.op, payload: q.payload });
        if (q.table.startsWith('chat_') && missing) return { data: null, error: { code: '42P01', message: `relation "${q.table}" does not exist` } };
        const rows = t[q.table];
        if (!rows) return { data: null, error: null };
        const match = (r) => q.filters.every((f) => (f[0] === 'eq' ? r[f[1]] === f[2] : f[0] === 'gte' ? r[f[1]] >= f[2] : f[0] === 'lt' ? r[f[1]] < f[2] : true));
        if (q.op === 'upsert') {
            const keys = { chat_identities: ['channel', 'external_id'], chat_app_threads: ['channel', 'thread_key', 'actor_key'], chat_app_active: ['channel', 'actor_key'], users: ['user_id'] }[q.table];
            const i = rows.findIndex((r) => keys.every((k) => r[k] === q.payload[k]));
            if (i >= 0) Object.assign(rows[i], q.payload); else rows.push({ ...q.payload });
            return { data: null, error: null };
        }
        if (q.op === 'update') { rows.filter(match).forEach((r) => Object.assign(r, q.payload)); return { data: null, error: null }; }
        if (q.op === 'delete') { t[q.table] = rows.filter((r) => !match(r)); return { data: null, error: null }; }
        const found = rows.filter(match);
        return q.single ? { data: found[0] ?? null, error: null } : { data: found, error: null };
    };
    return { tables: t, writes, from: (table) => makeBuilder(table, handler) };
}

export function fakeEvents() { const list = []; return { list, emit: (event, opts) => list.push({ event, ...opts }), names: () => list.map((e) => e.event) }; }

export const PREVIEW = 'https://prev-abc12345.vibebuild.cc';
export const THUMB = 'https://cdn.example.test/thumb.png';

/**
 * A build pipeline with the same shape as lib/telegram/pipeline.js. Builds go building -> ready after `steps` polls and get a
 * preview address; tweaks and forks answer at once (override with `tweak` / `fork` / `start`).
 */
export function fakeBuilds(db, { steps = 2, start, tweak, fork } = {}) {
    const calls = { start: [], progress: [], tweak: [], fork: [] };
    const polls = new Map();
    return {
        calls,
        async start(a) {
            calls.start.push(a);
            if (start) return start(a);
            const id = randomUUID();
            db.tables.projects.push({ id, creator_id: a.userId, title: 'Team Lunch Picker', status: 'building', preview_url: null, thumbnail_url: null });
            return { ok: true, projectId: id };
        },
        async progress(id, userId, caps) {
            calls.progress.push({ id, userId, caps });
            const n = (polls.get(id) || 0) + 1; polls.set(id, n);
            if (n < steps) return { status: 'building', phase: n === 1 ? 'generate' : 'verify', percent: 40 };
            const p = db.tables.projects.find((x) => x.id === id);
            if (p) { p.status = 'ready'; p.preview_url = PREVIEW; p.thumbnail_url = THUMB; }
            return { status: 'ready', notes: { changed: 'Added a vote button.' } };
        },
        async tweak(a) { calls.tweak.push(a); return tweak ? tweak(a) : { ok: true, notes: { changed: 'Buttons are blue now.' } }; },
        async fork(a) {
            calls.fork.push(a);
            if (fork) return fork(a);
            const src = db.tables.projects.find((x) => x.id === a.projectId);
            const id = randomUUID();
            db.tables.projects.push({ id, creator_id: a.userId, title: `${src?.title || ''} (Fork)`, status: 'ready', preview_url: null, thumbnail_url: null });
            return { ok: true, projectId: id, title: `${src?.title || ''} (Fork)` };
        },
    };
}

/** Waits until `fn()` is truthy (the apps do their work after answering the request). */
export async function until(fn, ms = 3000) {
    const end = Date.now() + ms;
    for (;;) {
        const v = await fn();
        if (v) return v;
        if (Date.now() > end) throw new Error('timed out waiting');
        await new Promise((r) => setTimeout(r, 5));
    }
}

export const FAST = { pollMs: 1, editMinMs: 0, previewWaitMs: 50 };
