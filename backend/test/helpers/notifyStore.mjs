// In-memory stand-in for scripts/lib/nextStepNotify/store.mjs, with the same methods.
import { zip, file } from './zip.mjs';

export const NOW = Date.parse('2026-12-10T15:00:00Z'); // 15:00 UTC
export const iso = (msAgo) => new Date(NOW - msAgo).toISOString();
export const H = 3_600_000; export const D = 86_400_000;
const UUID = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
export const pid = UUID;

/** A small quiz-like game app as a stored zip: it has no dark mode or touch controls, so ideas remain. */
export const GAME_ZIP = zip([file('index.html', '<html><head><meta name="viewport" content="width=device-width"></head><body><canvas id="c"></canvas><script src="game.js"></script></body></html>'), file('game.js', 'function loop(){ requestAnimationFrame(loop); score++; lives--; document.addEventListener("keydown", () => {}); }')]);
/** An app that already has every idea in the generic list, so nothing is left to suggest. */
export const FULL_ZIP = zip([file('index.html', '<html><head><meta name="viewport" content="width=device-width"></head><body>dark-mode data-theme navigator.share window.print @media print type="color" accent-color localstorage @keyframes undo settings</body></html>'), file('a.css', '@media (max-width: 600px) { .a { flex-wrap: wrap } } @keyframes x { from { opacity: 0 } } .b { transition: all 1s }')]);

export function makeStore({ projects = [], users = {}, apns = {}, regs = {}, active = [], log = [], bundles = {}, visits = [], titles = {} } = {}) {
    const s = {
        readOnly: false, calls: [], inserts: [], updates: [], cleared: [],
        projectsRows: projects, usersMap: users, logRows: log, nextId: 1, bundleReads: 0,
        async projects({ sinceIso }) { return s.projectsRows.filter((p) => p.status !== 'failed' && p.updated_at >= sinceIso).sort((a, b) => b.updated_at.localeCompare(a.updated_at)); },
        async users(ids) { return new Map(ids.filter((i) => s.usersMap[i]).map((i) => [i, { user_id: i, ...s.usersMap[i] }])); },
        async apns(ids) { return new Map(ids.filter((i) => apns[i]).map((i) => [i, apns[i]])); },
        async pushReg(ids) { return new Map(ids.filter((i) => regs[i]).map((i) => [i, regs[i]])); },
        async activeSince(ids) { return new Set(ids.filter((i) => active.includes(i))); },
        async log(ids, sinceIso) { return s.logRows.filter((r) => ids.includes(r.user_id) && r.created_at >= sinceIso); },
        async countSince(isoStr, kind) { return s.logRows.filter((r) => (r.status === 'sent' || r.status === 'pending') && r.created_at >= isoStr && (!kind || (r.kind || 'next_step') === kind)).length; },
        async visitRows({ sinceDay }) { return visits.filter((v) => v.day >= sinceDay); },
        async visitProjects(ids) { return new Map(s.projectsRows.filter((p) => ids.includes(p.id)).map((p) => [p.id, { id: p.id, creator_id: p.creator_id, title: titles[p.id] ?? `App ${p.id.slice(-2)}`, suggestions_enabled: p.suggestions_enabled }])); },
        async projectsCreated(ids) { const m = new Map(); for (const p of s.projectsRows) if (ids.includes(p.creator_id)) { if (!m.has(p.creator_id)) m.set(p.creator_id, []); m.get(p.creator_id).push(p.created_at); } return m; },
        async bundle(id) { s.bundleReads++; return bundles[id] === undefined ? { bundle: GAME_ZIP, initial_prompt: 'a snake game' } : bundles[id]; },
        async insertLog(row) {
            if (s.readOnly) throw new Error('store is read-only');
            if (s.logRows.some((r) => r.dedupe_key === row.dedupe_key && r.status !== 'failed')) return { duplicate: true };
            const id = UUID(9000 + s.nextId++); s.logRows.push({ id, created_at: new Date(Date.now()).toISOString(), opened_at: null, sent_at: null, ...row }); s.inserts.push(row); return { id };
        },
        async updateLog(id, patch) { if (s.readOnly) throw new Error('store is read-only'); Object.assign(s.logRows.find((r) => r.id === id), patch); s.updates.push([id, patch]); return true; },
        async clearFcmToken(u, t) { s.cleared.push([u, t]); },
    };
    return s;
}

export const project = (n, creator, o = {}) => ({ id: UUID(n), creator_id: creator, status: 'ready', created_at: iso(10 * D), updated_at: iso(10 * D), suggestions_enabled: true, ...o });
export const emailUser = (n, o = {}) => ({ email: `person${n}@mail.test`, fcm_token: null, platform: null, suggestion_notifications_enabled: true, ...o });
