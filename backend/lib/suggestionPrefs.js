// The two switches for next-step suggestions: the account's (users.suggestion_notifications_enabled) and a project's
// (projects.suggestions_enabled), both default on. Off at either level means: no notification for that project AND no ideas handed to
// the app (so the chips are hidden), see `allowed`.
//
// Failure rule: this feature must never make a build or change fail or slow. `allowed` answers true when the columns are missing
// (migration 20261208000000 not applied) or the database cannot be read, i.e. the behaviour from before this feature, and caches
// answers briefly. The settings routes, in contrast, say so when they cannot save.
const MISSING_COLUMN = (e) => !!e && (e.code === '42703' || e.code === 'PGRST204' || /column .*(does not exist|schema cache)/i.test(String(e.message || '')));

export function createSuggestionPrefs({ client, ttlMs = 30_000, now = () => Date.now(), maxEntries = 5000 }) {
    const cache = new Map(); // `${userId}|${projectId}` -> { ok, until }
    const key = (u, p) => `${u}|${p || ''}`;
    const forget = (userId) => { for (const k of cache.keys()) if (k.startsWith(`${userId}|`)) cache.delete(k); };

    async function account(userId) {
        const { data, error } = await client.from('users').select('suggestion_notifications_enabled').eq('user_id', userId).maybeSingle();
        if (error) return { available: !MISSING_COLUMN(error), failed: !MISSING_COLUMN(error), enabled: true };
        return { available: true, found: !!data, enabled: data ? data.suggestion_notifications_enabled !== false : true };
    }

    async function project(userId, projectId) {
        const { data, error } = await client.from('projects').select('suggestions_enabled, creator_id').eq('id', projectId).maybeSingle();
        if (error) return { available: !MISSING_COLUMN(error), failed: !MISSING_COLUMN(error), enabled: true };
        if (!data || data.creator_id !== userId) return { available: true, found: false, enabled: true };
        return { available: true, found: true, enabled: data.suggestions_enabled !== false };
    }

    return {
        /** True unless the account or the project has suggestions switched off. Never throws; unknown means true. */
        async allowed(userId, projectId) {
            if (!userId || typeof userId !== 'string') return true;
            try {
                const k = key(userId, projectId);
                const hit = cache.get(k);
                if (hit && hit.until > now()) return hit.ok;
                const a = await account(userId);
                let ok = a.enabled;
                if (ok && projectId && typeof projectId === 'string') ok = (await project(userId, projectId)).enabled;
                if (cache.size >= maxEntries) cache.delete(cache.keys().next().value);
                cache.set(k, { ok, until: now() + ttlMs });
                return ok;
            } catch { return true; }
        },

        /** { enabled, available } for the settings screen. `available` is false while the migration is not applied. */
        async getAccount(userId) { const a = await account(userId); return { enabled: a.enabled, available: a.available && !a.failed, ...(a.failed && { failed: true }) }; },

        /** { enabled, accountEnabled, available, found } for the project menu. found is false for a project that is not the caller's. */
        async getProject(userId, projectId) {
            const [a, p] = await Promise.all([account(userId), project(userId, projectId)]);
            return { enabled: p.enabled, accountEnabled: a.enabled, available: a.available && p.available && !a.failed && !p.failed, found: p.found !== false };
        },

        /** @returns {Promise<'ok'|'unavailable'|'no_account'|'error'>} */
        async setAccount(userId, enabled) {
            const { data, error } = await client.from('users').update({ suggestion_notifications_enabled: enabled === true }).eq('user_id', userId).select('user_id');
            forget(userId);
            if (error) return MISSING_COLUMN(error) ? 'unavailable' : 'error';
            return data?.length ? 'ok' : 'no_account';
        },

        /** @returns {Promise<'ok'|'unavailable'|'not_found'|'error'>} */
        async setProject(userId, projectId, enabled) {
            const { data, error } = await client.from('projects').update({ suggestions_enabled: enabled === true }).eq('id', projectId).eq('creator_id', userId).select('id');
            forget(userId);
            if (error) return MISSING_COLUMN(error) ? 'unavailable' : 'error';
            return data?.length ? 'ok' : 'not_found';
        },
        _clear: () => cache.clear(),
    };
}
