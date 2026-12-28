// A small in-memory stand-in for the three tables collaboration touches (projects, vibebuild_project_members, vibebuild_project_member_events).
// It understands the query shapes lib/collabStore.js and the routes use, and enforces the same unique indexes as the migration (error 23505),
// so races and duplicates behave like the real database. Anything it does not understand throws, so a test cannot pass on a silent no-op.
import { randomUUID } from 'node:crypto';

export function createCollabDb({ projects = [] } = {}) {
    const db = { projects: [...projects], members: [], events: [], failTable: new Set(), queries: [] };
    const tables = { projects: db.projects, vibebuild_project_members: db.members, vibebuild_project_member_events: db.events };

    function uniqueViolation(row, others) {
        const live = (o, st) => o.id !== row.id && o.project_id === row.project_id && o.status === st;
        if (row.status === 'pending' && others.some((o) => live(o, 'pending') && o.invited_email === row.invited_email)) return true;
        if (row.status === 'active' && others.some((o) => live(o, 'active') && (o.user_id === row.user_id || o.invited_email === row.invited_email))) return true;
        return false;
    }

    function from(name) {
        if (!(name in tables)) throw new Error(`fake db: unknown table ${name}`);
        const q = { name, op: 'select', filters: [], payload: null, single: false, maybe: false, head: false, count: false, order: null, lim: null, ret: false };
        const exec = () => {
            db.queries.push({ table: name, op: q.op, filters: q.filters.map((f) => [...f]) });
            if (db.failTable.has(name)) return { data: null, error: { code: '57P01', message: 'down' } };
            const rows = tables[name];
            const hit = (r) => q.filters.every(([op, c, v]) => {
                if (op === 'eq') return r[c] === v;
                if (op === 'in') return v.includes(r[c]);
                if (op === 'gte') return String(r[c]) >= String(v);
                throw new Error(`fake db: filter ${op}`);
            });
            if (q.op === 'insert') {
                const row = { id: randomUUID(), created_at: new Date().toISOString(), ...q.payload };
                if (name === 'vibebuild_project_members') {
                    if (row.status === 'pending' && (!row.token_hash || !row.expires_at)) return { data: null, error: { code: '23514', message: 'check' } };
                    if (!['editor', 'viewer'].includes(row.role)) return { data: null, error: { code: '23514', message: 'role check' } };
                    if (uniqueViolation(row, rows)) return { data: null, error: { code: '23505', message: 'unique' } };
                }
                rows.push(row);
                return { data: q.single ? row : [row], error: null };
            }
            if (q.op === 'update') {
                const matched = rows.filter(hit); const before = matched.map((r) => ({ ...r }));
                for (const r of matched) {
                    const next = { ...r, ...q.payload };
                    if (name === 'vibebuild_project_members' && uniqueViolation(next, rows)) { matched.forEach((m, i) => Object.assign(m, before[i])); return { data: null, error: { code: '23505', message: 'unique' } }; }
                    Object.assign(r, q.payload);
                }
                return { data: q.ret ? matched.map((r) => ({ ...r })) : null, error: null };
            }
            if (q.op === 'delete') { for (const r of rows.filter(hit)) rows.splice(rows.indexOf(r), 1); return { data: null, error: null }; }
            let out = rows.filter(hit).map((r) => ({ ...r }));
            if (q.order) out.sort((a, b) => (String(a[q.order[0]]) < String(b[q.order[0]]) ? -1 : 1) * (q.order[1] ? 1 : -1));
            if (q.lim != null) out = out.slice(0, q.lim);
            if (q.head) return { data: null, count: out.length, error: null };
            if (q.single) return q.maybe ? { data: out[0] ?? null, error: null } : (out[0] ? { data: out[0], error: null } : { data: null, error: { code: 'PGRST116' } });
            return { data: out, error: null };
        };
        const b = new Proxy({}, {
            get(_t, prop) {
                if (prop === 'then') return (res, rej) => Promise.resolve().then(exec).then(res, rej);
                if (prop === 'select') return (_cols, opts) => { if (q.op === 'select') { q.head = Boolean(opts?.head); } else q.ret = true; return b; };
                if (prop === 'insert' || prop === 'update' || prop === 'delete') return (payload) => { q.op = prop; q.payload = payload; return b; };
                if (prop === 'single' || prop === 'maybeSingle') return () => { q.single = true; q.maybe = prop === 'maybeSingle'; return b; };
                if (prop === 'eq' || prop === 'in' || prop === 'gte') return (c, v) => { q.filters.push([String(prop), c, v]); return b; };
                if (prop === 'order') return (c, o) => { q.order = [c, o?.ascending !== false]; return b; };
                if (prop === 'limit') return (n) => { q.lim = n; return b; };
                throw new Error(`fake db: method ${String(prop)}`);
            },
        });
        return b;
    }
    db.client = { from };
    return db;
}
