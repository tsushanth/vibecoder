// Growth signals: who comes (locale, coarse country), what language they write in, which accounts are ours, and the
// first-project / second-project milestones. Everything here is additive and best effort: a database that has not had the
// growth migration yet, a slow lookup or a thrown error never changes a signup, a build or a response, and no database call here
// can hold a request for longer than dbTimeoutMs.
//
// What is stored (see docs/analytics.md, "Growth signals"):
//   users:    locale (BCP-47), ui_language, country (2 letters), is_internal
//   projects: locale, country, prompt_lang, prompt_script
//   events:   the same values as props, plus `internal`
// Never stored: the IP address, the prompt text (only its language and script), any precise location.
//
// Trust: a request body names its user id, and while generate-auth runs in report mode that id is not proved. Nothing that is
// written onto a PERSON (their locale, country, internal flag) or that spends a once-only milestone is written unless the caller
// proved who they are (a valid access token for that id, or our own internal signature). A project row still gets its own
// prompt language, because that describes the project, not the person.
import { clientContext } from './clientContext.js';
import { promptTags } from './promptLanguage.js';
import { isMissingColumnError } from './signupSource.js';
import { verifiedUserId } from './verifiedUser.js';
import { checkInternalAuth } from './internalAuth.js';
import { withTimeout } from './withTimeout.js';
import { pickContext, BURST_MS } from './growthProps.js';

export { withTimeout, pickContext, BURST_MS };

/** Where a project row came from (projects.growth_origin). Rows made before the marker existed are null and count as generated. */
export const ORIGINS = Object.freeze(['generate', 'save', 'fork']);

/**
 * True when the caller proved they are `userId`: a valid access token for that id, or our own internal signature (the Telegram
 * and SMS bots). Anything else, including an anonymous request that merely names an id, is not trusted.
 */
export async function isTrustedActor(req, userId, { verify = verifiedUserId, internal = checkInternalAuth } = {}) {
    try {
        if (typeof userId !== 'string' || !userId) return false;
        if (internal(req, userId) === 'valid') return true;
        return (await verify(req)) === userId;
    } catch { return false; }
}

/**
 * @param {{ getClient: () => any, emit?: Function, matcher: { isInternal: Function }, env?: object, now?: () => number,
 *           ttlMs?: number, missTtlMs?: number, maxEntries?: number, retryAfterMs?: number, dbTimeoutMs?: number, log?: Console }} deps
 */
export function createGrowth({ getClient, emit = () => {}, matcher, env = process.env, now = Date.now, ttlMs = 10 * 60_000, missTtlMs = 30_000, maxEntries = 20_000, retryAfterMs = 60_000, dbTimeoutMs = 1500, log = console } = {}) {
    const cache = new Map(); // userId -> { at, value: { locale, country, internal, ui_language }, miss?: true }
    const pending = new Map();
    let missingUntil = 0;
    const warned = new Set();

    const columnsMissing = () => now() < missingUntil;
    // One warning per kind of error (a missing column is one kind, each other error code another), so a later different error is not hidden.
    function noteError(error, what) {
        const missing = isMissingColumnError(error);
        if (missing) missingUntil = now() + retryAfterMs;
        const kind = missing ? 'missing' : String(error?.code || 'none');
        if (warned.has(kind)) return;
        warned.add(kind);
        log.warn(missing ? `[growth] growth columns are not in the database yet; ${what} skipped (apply the growth signals migration)` : `[growth] ${what} failed code=${kind}`);
    }
    function remember(userId, value, miss = false) {
        cache.set(userId, { at: now(), value, ...(miss && { miss: true }) });
        while (cache.size > maxEntries) cache.delete(cache.keys().next().value);
    }

    /** What is stored for a person: { locale, country, internal, ui_language }, {} when unknown. Cached; a person with no row is cached briefly. Never throws. */
    async function userContext(userId) {
        try {
            if (typeof userId !== 'string' || !userId) return {};
            const hit = cache.get(userId);
            if (hit && now() - hit.at < (hit.miss ? missTtlMs : ttlMs)) return hit.value;
            if (columnsMissing()) return {};
            if (!pending.has(userId)) {
                const load = (async () => {
                    const client = getClient();
                    if (!client) return {};
                    const { data, error } = await client.from('users').select('locale, country, is_internal, ui_language').eq('user_id', userId).maybeSingle();
                    if (error) { noteError(error, 'user lookup'); return {}; }
                    if (!data) { remember(userId, {}, true); return {}; }
                    const value = { locale: data.locale || null, country: data.country || null, ui_language: data.ui_language || null, internal: data.is_internal === true };
                    remember(userId, value);
                    return value;
                })().finally(() => pending.delete(userId));
                pending.set(userId, load);
            }
            return await withTimeout(pending.get(userId), dbTimeoutMs, {});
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
        const { locale, country, uiLanguage } = clientContext(req, env);
        return { locale, country, uiLanguage, ...(typeof prompt === 'string' ? promptTags(prompt) : {}) };
    }

    async function onUserInner({ userId, email, locale, country, uiLanguage, isNew }) {
        const out = {};
        const internal = await matcher.isInternal({ userId, email });
        const known = isNew ? {} : await userContext(userId);
        const patch = {};
        if (locale && !known.locale) patch.locale = locale;
        if (country && !known.country) patch.country = country;
        if (uiLanguage && !known.ui_language) patch.ui_language = uiLanguage;
        if (internal && !known.internal) patch.is_internal = true;
        const merged = { locale: patch.locale || known.locale || null, country: patch.country || known.country || null, ui_language: patch.ui_language || known.ui_language || null, internal: internal || !!known.internal };
        if (Object.keys(patch).length && !columnsMissing()) {
            const client = getClient();
            const { error } = client ? await client.from('users').update(patch).eq('user_id', userId) : {};
            if (error) noteError(error, 'user context write');
            else remember(userId, merged);
        } else if (isNew) remember(userId, merged);
        // The stored first value wins over what this request says.
        if (merged.locale) out.locale = merged.locale;
        if (merged.country) out.country = merged.country;
        if (merged.ui_language) out.ui_lang = merged.ui_language;
        out.internal = merged.internal;
        return out;
    }

    /**
     * A person was seen on a signup or a later sign-in: fill the stored locale, country and UI language when they are still empty,
     * and set the internal flag when the account is on the list (never cleared here). Returns the props for a signup event.
     * The caller must have proved the person (register with a verified token, the account-row step, or the person's own new row).
     * Never throws and never takes longer than dbTimeoutMs: on a timeout it returns what the request itself says.
     */
    async function onUser(args = {}) {
        const { userId, locale, country, uiLanguage } = args;
        const fallback = { ...(locale && { locale }), ...(country && { country }), ...(uiLanguage && { ui_lang: uiLanguage }) };
        try {
            if (typeof userId !== 'string' || !userId) return {};
            return await withTimeout(onUserInner(args), dbTimeoutMs, fallback);
        } catch { return fallback; }
    }

    /**
     * A project row was just created: copy the request's context onto it and mark where it came from (`origin`: 'generate', 'save'
     * or 'fork'; see readyMilestones for why). Fire and forget; never throws.
     * `trusted` (a boolean, or a promise of one, see isTrustedActor): only a proved caller gets the person's own row updated and
     * the stored locale or country as a fallback. Otherwise only the project row is tagged.
     */
    async function recordProject({ projectId, userId, ctx, origin, trusted = false } = {}) {
        try {
            if (!projectId) return;
            const proved = (await trusted) === true;
            const stored = proved && userId ? await onUser({ userId, locale: ctx?.locale, country: ctx?.country, uiLanguage: ctx?.uiLanguage }) : {};
            const values = pickContext({ locale: ctx?.locale || stored.locale, country: ctx?.country || stored.country, prompt_lang: ctx?.prompt_lang, prompt_script: ctx?.prompt_script });
            if (ORIGINS.includes(origin)) values.growth_origin = origin;
            const client = getClient();
            if (client && Object.keys(values).length && !columnsMissing()) {
                const { error } = await withTimeout(client.from('projects').update(values).eq('id', projectId), dbTimeoutMs, {});
                if (error) noteError(error, 'project context write');
            }
        } catch { /* ignore */ }
    }

    /**
     * Which activation milestones a build that just finished READY earns, from the person's earlier READY projects that count.
     * What counts: a project made by the generator (growth_origin 'generate', or unmarked rows from before the marker existed) that
     * produced a ready build. Failed or still-building rows, forks ('fork') and saved or imported bundles ('save') never count, so a
     * failed first attempt does not turn the next build into the "second project", and a fork is not a first project.
     *   no earlier one              -> first_project and first_build_success (the first project that built)
     *   one earlier                 -> second_project; and first_* too when that earlier one is within BURST_MS (two builds finishing
     *                                  together each see the other, so the first project's own event may never have been sent)
     *   two earlier, both in a burst-> first_project, second_project, first_build_success
     *   otherwise                   -> nothing
     * The unique index app_events_milestone_once keeps one row per person and event, so a milestone sent twice is harmless.
     * `settled` is true when the person is clearly past the milestones (callers may stop asking). Never throws; on any error: no events.
     * The caller must have checked that the person proved who they are.
     */
    async function readyMilestones({ userId, projectId } = {}) {
        const none = { events: [], settled: false };
        try {
            const client = getClient();
            if (!client || typeof userId !== 'string' || !userId || columnsMissing()) return none;
            let q = client.from('projects').select('created_at').eq('creator_id', userId).eq('status', 'ready')
                .or('growth_origin.is.null,growth_origin.eq.generate').order('created_at', { ascending: true }).limit(3);
            if (projectId) q = q.neq('id', projectId);
            const { data, error } = await withTimeout(q, dbTimeoutMs, { error: { code: 'timeout' } });
            if (error) { noteError(error, 'milestone lookup'); return none; }
            if (!Array.isArray(data)) return none;
            const t = now();
            const near = (row) => { const at = Date.parse(row?.created_at); return Number.isFinite(at) && t - at <= BURST_MS; };
            if (data.length === 0) return { events: ['first_project', 'first_build_success'], settled: false };
            if (data.length === 1) return { events: near(data[0]) ? ['first_project', 'second_project', 'first_build_success'] : ['second_project'], settled: false };
            if (data.length === 2 && data.every(near)) return { events: ['first_project', 'second_project', 'first_build_success'], settled: false };
            return { events: [], settled: data.length >= 3 || !data.every(near) };
        } catch { return none; }
    }

    /** { prompt_lang, prompt_script, locale, country } stored on a project row, {} when unknown. Never throws. */
    async function projectContext(projectId) {
        try {
            const client = getClient();
            if (!client || !projectId || columnsMissing()) return {};
            const { data, error } = await withTimeout(client.from('projects').select('prompt_lang, prompt_script, locale, country').eq('id', projectId).maybeSingle(), dbTimeoutMs, { error: { code: 'timeout' } });
            if (error) { noteError(error, 'project lookup'); return {}; }
            return pickContext(data || {});
        } catch { return {}; }
    }

    return { requestContext, userContext, enrichProps, onUser, recordProject, readyMilestones, projectContext, _reset: () => { cache.clear(); pending.clear(); missingUntil = 0; warned.clear(); } };
}
