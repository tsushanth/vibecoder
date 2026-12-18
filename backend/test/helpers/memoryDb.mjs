/** A tiny in-memory stand-in that really applies select, delete, eq, in, and the or(and(id.gte,id.lte),...) filter, so tests
 *  about WHICH rows are found are not answered by the stub itself. Use as the handler of stubSupabase. */
export function memoryHandler(tables, { fail = () => null } = {}) {
    const matches = (row, [op, a, b]) => {
        if (op === 'eq') return row[a] === b;
        if (op === 'in') return b.includes(row[a]);
        if (op === 'or') {
            const ranges = [...a.matchAll(/and\(id\.gte\.([0-9a-f-]{36}),id\.lte\.([0-9a-f-]{36})\)/g)];
            if (!ranges.length || ranges.map((m) => m[0]).join(',') !== a) throw new Error(`filter not understood: ${a}`);
            return ranges.some((m) => row.id >= m[1] && row.id <= m[2]);
        }
        if (op === 'select') return true;
        throw new Error(`filter not understood: ${op}`);
    };
    return (q) => {
        const error = fail(q);
        if (error) return { data: null, error };
        const all = tables[q.table] || [];
        const hit = all.filter((row) => q.filters.every((f) => matches(row, f)));
        if (q.op === 'delete') { tables[q.table] = all.filter((r) => !hit.includes(r)); return { data: null, error: null }; }
        if (q.op !== 'select') return { data: null, error: null };
        if (q.single) return hit.length === 1 ? { data: { ...hit[0] }, error: null } : { data: null, error: { code: 'PGRST116' } };
        return { data: hit.map((r) => ({ ...r })), error: null };
    };
}
