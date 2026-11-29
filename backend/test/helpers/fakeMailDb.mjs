// A small in-memory stand-in for the tables the return mail service touches, with the unique keys the migration declares.
// Supports the query shapes the service uses; anything else throws so a test cannot silently pass on an unsupported call.
export function createFakeMailDb(seed = {}) {
    const t = { users: [], projects: [], app_events: [], return_mail_sends: [], return_mail_suppressions: [], ...seed };
    const calls = [];
    const fail = {}; // table -> error to return for every call, to test fail-closed paths
    let seq = 0;

    const unique = {
        return_mail_sends: (a, b) => a.user_id === b.user_id && a.campaign === b.campaign,
        return_mail_suppressions: (a, b) => a.user_id === b.user_id,
    };

    function builder(table) {
        const q = { op: 'select', filters: [], order: null, limit: null, payload: null, opts: null, single: false, maybe: false };
        const run = () => {
            calls.push({ table, op: q.op, filters: q.filters.map((f) => f.slice(0, 2)) });
            if (fail[table]) return { data: null, error: fail[table] };
            const rows = t[table];
            if (!rows) throw new Error(`fake db: unknown table ${table}`);
            const match = (r) => q.filters.every(([op, col, val]) => (op === 'eq' ? r[col] === val : op === 'in' ? val.includes(r[col]) : op === 'gte' ? r[col] >= val : op === 'lte' ? r[col] <= val : op === 'neq' ? r[col] !== val : (() => { throw new Error(`fake db: filter ${op}`); })()));
            if (q.op === 'select') {
                let out = rows.filter(match);
                if (q.order) out = [...out].sort((a, b) => (a[q.order.col] < b[q.order.col] ? 1 : -1) * (q.order.asc ? -1 : 1));
                if (q.limit != null) out = out.slice(0, q.limit);
                if (q.count === 'exact') return { data: q.head ? null : out, count: out.length, error: null };
                if (q.single) return out[0] ? { data: out[0], error: null } : (q.maybe ? { data: null, error: null } : { data: null, error: { code: 'PGRST116' } });
                return { data: out, error: null };
            }
            if (q.op === 'insert' || q.op === 'upsert') {
                const list = Array.isArray(q.payload) ? q.payload : [q.payload];
                for (const row of list) {
                    const dupe = unique[table] && rows.find((r) => unique[table](r, row));
                    if (dupe) {
                        if (q.op === 'upsert' && q.opts?.ignoreDuplicates) continue;
                        if (q.op === 'upsert') { Object.assign(dupe, row); continue; }
                        return { data: null, error: { code: '23505', message: 'duplicate key' } };
                    }
                    rows.push({ id: ++seq, ...row });
                }
                return { data: null, error: null };
            }
            if (q.op === 'update') { for (const r of rows.filter(match)) Object.assign(r, q.payload); return { data: null, error: null }; }
            if (q.op === 'delete') { t[table] = rows.filter((r) => !match(r)); return { data: null, error: null }; }
            throw new Error(`fake db: op ${q.op}`);
        };
        const b = new Proxy({}, {
            get(_t, prop) {
                if (prop === 'then') return (res, rej) => Promise.resolve().then(run).then(res, rej);
                if (prop === 'single' || prop === 'maybeSingle') return () => { q.single = true; q.maybe = prop === 'maybeSingle'; return b; };
                if (prop === 'select') return (_cols, opts) => { if (q.op === 'select') { q.count = opts?.count; q.head = opts?.head; } return b; };
                if (prop === 'insert' || prop === 'update' || prop === 'upsert') return (payload, opts) => { q.op = prop; q.payload = payload; q.opts = opts; return b; };
                if (prop === 'delete') return () => { q.op = 'delete'; return b; };
                if (prop === 'order') return (col, o) => { q.order = { col, asc: o?.ascending !== false }; return b; };
                if (prop === 'limit') return (n) => { q.limit = n; return b; };
                return (...args) => { q.filters.push([String(prop), ...args]); return b; };
            },
        });
        return b;
    }
    const rpcs = {};
    return { t, calls, fail, rpcs, from: builder, rpc: async (name, args) => { calls.push({ table: `rpc:${name}`, op: 'rpc', filters: [] }); if (!rpcs[name]) throw new Error(`fake db: rpc ${name}`); return rpcs[name](args); } };
}
