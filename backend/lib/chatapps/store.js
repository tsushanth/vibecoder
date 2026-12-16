// What the Slack and Google Chat apps remember, and nothing more: which VibeBuild account a chat identity is linked to, which app a
// thread belongs to (so "change X" in that thread changes that app), and the build being followed (so a deploy can resume it).
// Ids only: no message text, prompt or name is written here. Tables: supabase/migrations/20261216000000_chat_apps.sql.
//
// Every write goes to memory as well, and every read falls back to memory, so the apps still work (until a restart) while the
// migration is not applied or the database is slow.

const DAY = 24 * 60 * 60 * 1000;
const MISSING = (e) => e && (e.code === '42P01' || e.code === 'PGRST205' || /does not exist|schema cache|could not find the table/i.test(String(e.message || '')));

export function createChatStore({ db, channel, now = () => Date.now(), log = console, cacheMs = 60_000, maxMemory = 20_000 } = {}) {
    const identities = new Map(); // externalId -> { userId, at }
    const threads = new Map();    // `${threadKey}\u0000${actorKey}` -> projectId
    const active = new Map();     // actorKey -> record
    let warned = false;

    const safe = async (fn, fallback) => {
        try {
            const r = await fn();
            if (r?.error) { if (MISSING(r.error) && !warned) { warned = true; log.warn?.(`[chatapps:${channel}] tables missing (migration not applied?): working from memory`); } return fallback; }
            return r;
        } catch { return fallback; }
    };
    const cap = (map) => { while (map.size > maxMemory) map.delete(map.keys().next().value); };

    /** The linked VibeBuild account of a chat identity, or null. */
    async function linkedUser(externalId) {
        const hit = identities.get(externalId);
        if (hit && now() - hit.at < cacheMs) return hit.userId;
        const r = await safe(() => db.from('chat_identities').select('user_id').eq('channel', channel).eq('external_id', externalId).maybeSingle(), null);
        const userId = r ? (r.data?.user_id || null) : (hit?.userId ?? null);
        identities.set(externalId, { userId, at: now() }); cap(identities);
        return userId;
    }

    async function bindIdentity(externalId, userId) {
        identities.set(externalId, { userId, at: now() }); cap(identities);
        await safe(() => db.from('chat_identities').upsert({ channel, external_id: externalId, user_id: userId, updated_at: new Date(now()).toISOString() }, { onConflict: 'channel,external_id' }), null);
    }

    /** projects.creator_id references users(user_id): an unlinked chat identity needs a row before its first build. */
    async function ensureUser(userId, displayName) {
        const r = await safe(() => db.from('users').upsert({ user_id: userId, display_name: String(displayName || '').slice(0, 100) || null, email: null, updated_at: new Date(now()).toISOString() }, { onConflict: 'user_id' }), null);
        return !!r;
    }

    /** Apps built before the identity was linked move to the real account, so they show up in VibeBuild. */
    async function moveProjects(fromUserId, toUserId) {
        if (!fromUserId || fromUserId === toUserId) return;
        await safe(() => db.from('projects').update({ creator_id: toUserId }).eq('creator_id', fromUserId), null);
    }

    async function project(id) {
        const r = await safe(() => db.from('projects').select('id, title, creator_id, preview_url, thumbnail_url').eq('id', id).maybeSingle(), null);
        return r?.data || null;
    }

    /** Which app in this thread belongs to this person: { own: projectId|null, any: boolean } (any: some app lives here). */
    async function threadApp(threadKey, actorKey) {
        if (!threadKey) return { own: null, any: false };
        const r = await safe(() => db.from('chat_app_threads').select('actor_key, project_id').eq('channel', channel).eq('thread_key', threadKey).limit(50), null);
        const rows = Array.isArray(r?.data) ? r.data : [];
        const own = rows.find((x) => x.actor_key === actorKey)?.project_id || threads.get(`${threadKey}\u0000${actorKey}`) || null;
        const any = rows.length > 0 || [...threads.keys()].some((k) => k.startsWith(`${threadKey}\u0000`));
        return { own, any };
    }

    async function mapThread(threadKey, actorKey, projectId) {
        if (!threadKey || !projectId) return;
        threads.delete(`${threadKey}\u0000${actorKey}`); threads.set(`${threadKey}\u0000${actorKey}`, projectId); cap(threads);
        await safe(() => db.from('chat_app_threads').upsert({ channel, thread_key: threadKey, actor_key: actorKey, project_id: projectId, updated_at: new Date(now()).toISOString() }, { onConflict: 'channel,thread_key,actor_key' }), null);
    }

    async function saveActive(rec) {
        active.set(rec.actorKey, rec);
        await safe(() => db.from('chat_app_active').upsert({ channel, actor_key: rec.actorKey, project_id: rec.projectId, conv: rec.conv, status_ref: rec.ref, language: rec.lang, user_id: rec.userId, started_at: new Date(rec.startedAt).toISOString() }, { onConflict: 'channel,actor_key' }), null);
    }

    async function clearActive(actorKey) {
        active.delete(actorKey);
        await safe(() => db.from('chat_app_active').delete().eq('channel', channel).eq('actor_key', actorKey), null);
    }

    /** Builds that were being followed when the last process stopped (started within `windowMs`). */
    async function listActive(windowMs) {
        const since = new Date(now() - windowMs).toISOString();
        const r = await safe(() => db.from('chat_app_active').select('*').eq('channel', channel).gte('started_at', since), null);
        return (Array.isArray(r?.data) ? r.data : []).map((x) => ({ actorKey: x.actor_key, projectId: x.project_id, conv: x.conv, ref: x.status_ref, lang: x.language, userId: x.user_id, startedAt: Date.parse(x.started_at) || now() }));
    }

    /** Thread mappings older than 180 days are dropped (the apps themselves stay in VibeBuild). */
    async function prune() {
        await safe(() => db.from('chat_app_threads').delete().eq('channel', channel).lt('updated_at', new Date(now() - 180 * DAY).toISOString()), null);
    }

    return { linkedUser, bindIdentity, ensureUser, moveProjects, project, threadApp, mapThread, saveActive, clearActive, listActive, prune };
}
