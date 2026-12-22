// Keeps the project_suggestions pool (the Create-screen idea chips, GET /api/projects/suggestions) from running dry.
//
// Why: a chip that starts a build is marked status='used' (markSuggestionAsUsed in routes/projects.routes.js) and nothing ever put
// rows back. The table was seeded once with 6 ideas, all 6 were used by March 2026, and since then every client got the built-in
// fallback list (watcher check vb_idea_pool). Now each cache refresh tops the pool up when it is low:
//   1. the least recently used rows come back (status 'active' again), so ideas rotate instead of disappearing for good;
//   2. if that is still short, built-in ideas the table does not hold yet are added (source 'built_in'; their translations exist in
//      lib/suggestionTranslations, so they show in every app language).
// No model call, no cost. Several API machines may top up at once: the insert ignores prompts that already exist (unique index
// project_suggestions_prompt_key), and recycling the same row twice is harmless.

export const POOL_MIN = 12;     // top up below this many active ideas (the watcher alerts below 6)
export const POOL_TARGET = 30;  // and fill back to this many

/**
 * One top-up pass. Never throws. Resolves { active, recycled, added } or { error } (then nothing more was attempted).
 * @param {{ db: any, builtIns: {label: string, prompt: string}[], min?: number, target?: number, now?: () => number }} opts
 */
export async function topUpSuggestionPool({ db, builtIns, min = POOL_MIN, target = POOL_TARGET, now = Date.now }) {
    try {
        const { count, error } = await db.from('project_suggestions').select('id', { count: 'exact', head: true }).eq('status', 'active');
        if (error || typeof count !== 'number') return { error: 'count' };
        const out = { active: count, recycled: 0, added: 0 };
        if (count >= min) return out;
        let need = target - count;

        const { data: used, error: usedError } = await db.from('project_suggestions').select('id')
            .eq('status', 'used').order('used_at', { ascending: true, nullsFirst: true }).limit(need);
        if (usedError) return { ...out, error: 'used_read' };
        const ids = (used || []).map((r) => r.id).filter(Boolean);
        if (ids.length) {
            const { error: upError } = await db.from('project_suggestions').update({ status: 'active', used_at: null }).in('id', ids);
            if (upError) return { ...out, error: 'recycle' };
            out.recycled = ids.length; need -= ids.length;
        }
        if (need <= 0) { out.active += out.recycled; return out; }

        const { data: all, error: allError } = await db.from('project_suggestions').select('prompt');
        if (allError) return { ...out, error: 'prompts_read' };
        const have = new Set((all || []).map((r) => r.prompt));
        const rows = (builtIns || []).filter((s) => s?.prompt && !have.has(s.prompt)).slice(0, need)
            .map((s) => ({ label: s.label, prompt: s.prompt, status: 'active', source: 'built_in', created_at: new Date(now()).toISOString() }));
        if (rows.length) {
            const { error: insError } = await db.from('project_suggestions').upsert(rows, { onConflict: 'prompt', ignoreDuplicates: true });
            if (insError) return { ...out, error: 'insert' };
            out.added = rows.length;
        }
        out.active += out.recycled + out.added;
        return out;
    } catch {
        return { error: 'unreachable' };
    }
}
