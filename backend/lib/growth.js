// Growth signals: who comes (locale, coarse country), what language they write in, which accounts are ours, and the
// first-project / second-project milestones. Everything here is additive and best effort: a database that has not had the
// growth migration yet, a slow lookup or a thrown error never changes a signup, a build or a response.
//
// What is stored (see docs/analytics.md, "Growth signals"):
//   users:    locale (BCP-47), country (2 letters), is_internal
//   projects: locale, country, prompt_lang, prompt_script
//   events:   the same values as props, plus `internal`
// Never stored: the IP address, the prompt text (only its language and script), any precise location.
import { clientContext } from './clientContext.js';
import { promptTags } from './promptLanguage.js';
import { isMissingColumnError } from './signupSource.js';

const DAY_KEYS = ['locale', 'country', 'prompt_lang', 'prompt_script'];

/** Copies the non-empty growth keys of `ctx`. */
export const pickContext = (ctx) => {
    const out = {};
    for (const k of DAY_KEYS) if (ctx && typeof ctx[k] === 'string' && ctx[k]) out[k] = ctx[k];
    return out;
};

/**
 * @param {{ getClient: () => any, emit?: Function, matcher: { isInternal: Function }, env?: object, now?: () => number,
 *           ttlMs?: number, maxEntries?: number, retryAfterMs?: number, log?: Console }} deps
 */
export function createGrowth({ getClient, emit = () => {}, matcher, env = process.env, now = Date.now, ttlMs = 10 * 60_000, maxEntries = 20_000, retryAfterMs = 60_000, log = console } = {}) {
    const cache = new Map(); // userId -> { at, value: { locale, country, internal } }
    const pending = new Map();
    let missingUntil = 0;
    let warned = false;

    const columnsMissing = () => now() < missingUntil;
    function noteError(error, what) {
        if (isMissingColumnError(error)) {
            missingUntil = now() + retryAfterMs;
            if (!warned) { warned = true; log.warn(`[growth] growth columns are not in the database yet; ${what} skipped (apply the growth signals migration)`); }
        } else if (!warned) { warned = true; log.warn(`[growth] ${what} failed code=${error?.code || 'none'}`); }
    }
    function remember(userId, value) {
        cache.set(userId, { at: now(), value });
        while (cache.size > maxEntries) cache.delete(cache.keys().next().value);
    }

    /** What is stored for a person: { locale, country, internal }, {} when unknown. Cached for ttlMs. Never throws. */
    async function userContext(userId) {
        try {
            if (typeof userId !== 'string' || !userId) return {};
            const hit = cache.get(userId);
            if (hit && now() - hit.at < ttlMs) return hit.value;
            if (columnsMissing()) return {};
            if (!pending.has(userId)) {
                const load = (async () => {
                    const client = getClient();
                    if (!client) return {};
                    const { data, error } = await client.from('users').select('locale, country, is_internal').eq('user_id', userId).maybeSingle();
                    if (error) { noteError(error, 'user lookup'); return {}; }
                    const value = data ? { locale: data.locale || null, country: data.country || null, internal: data.is_internal === true } : {};
                    // A person with no row yet is not cached for long: the row may be created a moment later.
                    if (data) remember(userId, value);
                    return value;
                })().finally(() => pending.delete(userId));
                pending.set(userId, load);
            }
            return await pending.get(userId);
        } catch { return {}; }
    }

    /** Props every event of this person carries (the app_events enricher). */
    async function enrichProps(userId) {
        const c = await userContext(userId);
        const out = {};
        if (c.locale) out.locale = c.locale;
        if (c.country) out.country = c.country;
        if (typeof c.internal === 'boolean') out.internal = c.internal;
        return out;
    }

    /** Pure and synchronous: what this request says about the person and (when given) about the prompt. */
    function requestContext(req, prompt) {
        const { locale, country } = clientContext(req, env);
        return { locale, country, ...(typeof prompt === 'string' ? promptTags(prompt) : {}) };
    }

    /**
     * A person was seen on a signup or a later sign-in: fill the stored locale and country when they are still empty, and set
     * the internal flag when the account is on the list (never cleared here). Returns the props for a signup event.
     */
    async function onUser({ userId, email, locale, country, isNew = false } = {}) {
        const out = {};
        try {
            if (typeof userId !== 'string' || !userId) return out;
            const internal = await matcher.isInternal({ userId, email });
            const known = isNew ? {} : await userContext(userId);
            const patch = {};
            if (locale && !known.locale) patch.locale = locale;
            if (country && !known.country) patch.country = country;
            if (internal && !known.internal) patch.is_internal = true;
            if (Object.keys(patch).length && !columnsMissing()) {
                const client = getClient();
                const { error } = client ? await client.from('users').update(patch).eq('user_id', userId) : {};
                if (error) noteError(error, 'user context write');
                else remember(userId, { locale: patch.locale || known.locale || null, country: patch.country || known.country || null, internal: internal || !!known.internal });
            }
            const finalLocale = known.locale || locale;
            const finalCountry = known.country || country;
            if (finalLocale) out.locale = finalLocale;
            if (finalCountry) out.country = finalCountry;
            out.internal = internal || !!known.internal;
        } catch { /* growth data must never break a signup */ }
        return out;
    }

    /**
     * A project row was just created: copy the request's context onto it (falling back to what is stored for the person), and
     * emit first_project / second_project when this is their first or second project. Fire and forget; never throws.
     */
    async function recordProject({ projectId, userId, ctx, source, milestones = false } = {}) {
        try {
            if (!projectId) return;
            // Also fills the person's own locale / country / internal flag when an older path (a chat bot, an app that never registered) left them empty.
            const stored = userId ? await onUser({ userId, locale: ctx?.locale, country: ctx?.country }) : {};
            const values = pickContext({ locale: ctx?.locale || stored.locale, country: ctx?.country || stored.country, prompt_lang: ctx?.prompt_lang, prompt_script: ctx?.prompt_script });
            const client = getClient();
            if (client && Object.keys(values).length && !columnsMissing()) {
                const { error } = await client.from('projects').update(values).eq('id', projectId);
                if (error) noteError(error, 'project context write');
            }
            if (milestones && client && userId) {
                const { count, error } = await client.from('projects').select('id', { count: 'exact', head: true }).eq('creator_id', userId);
                if (error) return;
                const props = { ...(source && { source }), ...values };
                if (count === 1) emit('first_project', { userId, props });
                else if (count === 2) emit('second_project', { userId, props });
            }
        } catch { /* ignore */ }
    }

    /** { prompt_lang, prompt_script, locale, country } stored on a project row, {} when unknown. Never throws. */
    async function projectContext(projectId) {
        try {
            const client = getClient();
            if (!client || !projectId || columnsMissing()) return {};
            const { data, error } = await client.from('projects').select('prompt_lang, prompt_script, locale, country').eq('id', projectId).maybeSingle();
            if (error) { noteError(error, 'project lookup'); return {}; }
            return pickContext(data || {});
        } catch { return {}; }
    }

    return { requestContext, userContext, enrichProps, onUser, recordProject, projectContext, _reset: () => { cache.clear(); pending.clear(); missingUntil = 0; warned = false; } };
}
