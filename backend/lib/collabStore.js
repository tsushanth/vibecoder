// Database access for project collaboration (tables in supabase/migrations/20261129000000_project_collaboration.sql, NOT applied yet).
// Every function takes the supabase client, scopes every read and write by BOTH the project id and the row id or user id (a row id taken
// from another project matches nothing), and returns null, [] or false on a database error: callers treat that as "no" (fail closed).
import { createHash } from 'node:crypto';

const T = 'vibebuild_project_members';
const E = 'vibebuild_project_member_events';
const COLS = 'id, project_id, user_id, invited_email, role, status, invited_by, created_at, expires_at, accepted_at';

/** The ACTIVE membership of one user in one project, or null. Throws on a database error so the caller can tell "no" from "unknown". */
export async function getMember(client, projectId, userId) {
    const { data, error } = await client.from(T).select(COLS).eq('project_id', projectId).eq('user_id', userId).eq('status', 'active').maybeSingle();
    if (error) throw new Error('member_lookup_failed');
    return data || null;
}

export async function getInvite(client, projectId, id) {
    const { data, error } = await client.from(T).select(`${COLS}, token_hash`).eq('project_id', projectId).eq('id', id).maybeSingle();
    if (error) throw new Error('invite_lookup_failed');
    return data || null;
}

export async function listRows(client, projectId) {
    const { data, error } = await client.from(T).select(COLS).eq('project_id', projectId).in('status', ['pending', 'active']).order('created_at', { ascending: true }).limit(200);
    if (error) throw new Error('member_list_failed');
    return data || [];
}

export async function activeByEmail(client, projectId, emailLc) {
    const { data, error } = await client.from(T).select('id').eq('project_id', projectId).eq('invited_email', emailLc).eq('status', 'active').limit(1);
    if (error) throw new Error('member_lookup_failed');
    return (data || []).length > 0;
}

/** Count rows. `where` is a list of [column, value] equals plus optional `{ in: [col, values] }` and `since` (created_at >=). */
export async function countRows(client, { eq = [], inList = null, since = null } = {}) {
    let q = client.from(T).select('id', { count: 'exact', head: true });
    for (const [c, v] of eq) q = q.eq(c, v);
    if (inList) q = q.in(inList[0], inList[1]);
    if (since) q = q.gte('created_at', since);
    const { count, error } = await q;
    if (error) throw new Error('member_count_failed');
    return count || 0;
}

/** @returns {Promise<{row?:object, duplicate?:boolean}>} duplicate = the unique index refused it (same address already pending or active in this project). */
export async function insertInvite(client, row) {
    const { data, error } = await client.from(T).insert(row).select(COLS).single();
    if (error) { if (error.code === '23505') return { duplicate: true }; throw new Error('invite_insert_failed'); }
    return { row: data };
}

/** A guarded update: changes the row only while it is still in `from` status, and says whether it did (false = someone got there first). */
export async function transition(client, projectId, id, from, patch) {
    const { data, error } = await client.from(T).update(patch).eq('project_id', projectId).eq('id', id).eq('status', from).select(COLS);
    if (error) { if (error.code === '23505') return { conflict: true }; throw new Error('member_update_failed'); }
    return { row: (data || [])[0] || null };
}

/** Role change on an active row of this project. */
export async function setRole(client, projectId, id, role) {
    const { data, error } = await client.from(T).update({ role }).eq('project_id', projectId).eq('id', id).eq('status', 'active').select(COLS);
    if (error) throw new Error('member_update_failed');
    return (data || [])[0] || null;
}

export async function sharedProjectIds(client, userId) {
    const { data, error } = await client.from(T).select('project_id, role').eq('user_id', userId).eq('status', 'active').limit(200);
    if (error) throw new Error('member_list_failed');
    return data || [];
}

export const emailDigest = (emailLc) => createHash('sha256').update(`vb-collab:${emailLc}`).digest('hex').slice(0, 16);

/** Append one audit row. Never stores an email address, a token or request content. Returns true when written. */
export async function insertEvent(client, { project_id, actor_id, event, subject = null, detail = {} }) {
    try {
        const { error } = await client.from(E).insert({ project_id, actor_id, event, subject, detail });
        return !error;
    } catch { return false; }
}
