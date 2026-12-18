// Glue between the build/tweak routes and lib/appEvents.js: remembers when each build started so build_ready / build_failed can
// carry a duration, decides plan_step_skipped, throttles `login`, and looks up the owner of a project when a callback has only an id.
// Pure in-memory bookkeeping (bounded, TTL) plus fire-and-forget emits; nothing here can throw into a route.
import { promptLengthBucket } from './appEvents.js';
import { bundleUsesBackend } from './bundleBackend.js';
import { pickContext } from './growthProps.js';

const START_TTL_MS = 60 * 60 * 1000;
const MAX_ENTRIES = 5000;
const PLAN_WINDOW_MS = 30 * 60 * 1000;
const LOGIN_WINDOW_MS = 30 * 60 * 1000;

function prune(map, ttlMs, now) {
    if (map.size < MAX_ENTRIES) return;
    for (const [k, v] of map) { if (now - (v.at ?? v) > ttlMs) map.delete(k); }
    // still full (a burst of fresh entries): drop the oldest so memory stays bounded
    while (map.size >= MAX_ENTRIES) map.delete(map.keys().next().value);
}

/**
 * @param {{ emit: Function, getClient?: () => any, now?: () => number }} deps
 */
export function createBuildEvents({ emit, getClient = () => null, now = Date.now, projectContext = async () => ({}), readyMilestones = async () => ({ events: [], settled: false }) }) {
    const starts = new Map();   // projectId -> { at, userId, kind }
    const plans = new Map();    // userId -> time of the last /plan call
    const logins = new Map();   // userId -> time of the last login event
    const settled = new Set(); // people clearly past the activation milestones (this process stops asking about them)

    /**
     * Records that a build started and emits build_started. `prompt` is used only for its length. `ctx` (lib/growthProps.js) is the
     * growth context (locale, country, prompt_lang, prompt_script); `trusted` says whether the caller proved who they are. `tags`
     * (lib/promptTags.js, only passed when LANGUAGE_FIRST_ENABLED=true) are the prompt_source / chip_id / lf_lang props; they ride
     * on build_started and are also written as their own prompt_source and prompt_lang events. Without `tags` nothing here changes.
     * Two language labels, two keys: prompt_lang is the growth detector (lib/promptLanguage.js, also projects.prompt_lang), lf_lang the
     * language-first one (lib/promptLang.js). They use different vocabularies, so they never share a key.
     */
    function buildStarted({ projectId, userId, source, prompt, kind = 'new', tags, ctx, trusted }) {
        try {
            const t = now();
            if (projectId) { prune(starts, START_TTL_MS, t); starts.set(projectId, { at: t, userId: userId || null, kind, source, ctx: pickContext(ctx), trusted }); }
            emit('build_started', { userId, props: {
                ...(tags || {}),
                ...pickContext(ctx),
                source, build_kind: kind,
                prompt_length_bucket: promptLengthBucket(typeof prompt === 'string' ? prompt.length : NaN),
                plan_step_skipped: kind === 'new' ? planSkipped(userId, t) : undefined,
            } });
            if (tags) {
                if (tags.prompt_source) emit('prompt_source', { userId, props: { source, prompt_source: tags.prompt_source, chip_id: tags.chip_id } });
                if (tags.lf_lang) emit('prompt_lang', { userId, props: { source, lf_lang: tags.lf_lang } });
            }
        } catch { /* never break a build */ }
    }
    const planSkipped = (userId, t) => !(userId && plans.has(userId) && t - plans.get(userId) < PLAN_WINDOW_MS);

    /** Called by POST /plan: the person saw the plan step (even if they then built something else). */
    function planRequested(userId) {
        try {
            if (typeof userId !== 'string' || !userId) return;
            const t = now();
            if (plans.size >= MAX_ENTRIES) { for (const [k, v] of plans) { if (t - v > PLAN_WINDOW_MS) plans.delete(k); } while (plans.size >= MAX_ENTRIES) plans.delete(plans.keys().next().value); }
            plans.set(userId, t);
        } catch { /* ignore */ }
    }

    async function owners(projectIds) {
        // For ids with no in-memory start (restart, cron sweep): the owner and creation time from the row. Best effort.
        const out = new Map();
        try {
            const client = getClient();
            if (!client || !projectIds.length) return out;
            const { data } = await client.from('projects').select('id, creator_id, created_at').in('id', projectIds);
            for (const r of Array.isArray(data) ? data : []) if (r?.id) out.set(r.id, { userId: r.creator_id || null, at: Date.parse(r.created_at) });
        } catch { /* ignore */ }
        return out;
    }

    async function hasNoReadyBuild(userId) {
        try {
            const client = getClient();
            if (!client) return false;
            const { count, error } = await client.from('app_events').select('id', { count: 'exact', head: true }).eq('user_id', userId).eq('event', 'build_ready');
            return !error && count === 0;
        } catch { return false; }
    }

    async function outcome(event, projectIds, { source, code, status, userId, bundle } = {}) {
        try {
            const usesBackend = bundle === undefined ? undefined : bundleUsesBackend(bundle); // yes or no, nothing from the app
            const ids = (Array.isArray(projectIds) ? projectIds : [projectIds]).filter(Boolean);
            const t = now();
            const known = new Map();
            const missing = [];
            for (const id of ids) {
                const s = starts.get(id);
                if (s) { known.set(id, s); starts.delete(id); } else missing.push(id);
            }
            const looked = missing.length ? await owners(missing) : new Map();
            for (const id of ids) {
                const s = known.get(id) || looked.get(id) || {};
                const who = s.userId || userId || null;
                // The person's first ready build, asked before this build_ready row exists (best effort: an unreadable table means no first_build_completed).
                const first = event === 'build_ready' && who ? await hasNoReadyBuild(who) : false;
                // Language and place: from the start of this build, else (restart, sweep, callback) from the project row.
                const ctx = s.ctx?.prompt_lang ? s.ctx : { ...s.ctx, ...(await projectContext(id)) };
                emit(event, { userId: who, props: {
                    ...pickContext(ctx),
                    duration_ms: Number.isFinite(s.at) ? t - s.at : undefined,
                    build_kind: s.kind,
                    source: s.source || source,
                    error_code: code,
                    status: Number.isInteger(status) ? status : undefined,
                    ...(usesBackend !== undefined && { uses_backend: usesBackend }),
                } });
                if (first) emit('first_build_completed', { userId: who, props: { build_kind: s.kind, source: s.source || source } });
                // Activation milestones (first_project, second_project, first_build_success) for a build that finished READY. Only when the
                // person proved who they are when the build started (a body user id alone could spend someone else's milestone), and
                // only for a build this process saw start. What counts as a project here: lib/growth.js readyMilestones.
                if (event === 'build_ready' && who && s.trusted !== undefined && !settled.has(who) && (await s.trusted) === true) {
                    const r = await readyMilestones({ userId: who, projectId: id });
                    if (r.settled) { if (settled.size >= MAX_ENTRIES) settled.delete(settled.values().next().value); settled.add(who); }
                    for (const name of r.events) emit(name, { userId: who, props: { ...pickContext(ctx), build_kind: s.kind, source: s.source || source, duration_ms: Number.isFinite(s.at) ? t - s.at : undefined } });
                }
            }
        } catch { /* ignore */ }
    }

    /** The build came back as a question instead of an app: question_shown, with the time it took to ask. */
    async function buildAsked(projectId, { userId, source, optionCount, round } = {}) {
        try {
            const t = now();
            let s = starts.get(projectId);
            if (s) starts.delete(projectId); else s = (await owners([projectId])).get(projectId) || {};
            emit('question_shown', { userId: s.userId || userId || null, props: {
                duration_ms: Number.isFinite(s.at) ? t - s.at : undefined, build_kind: s.kind, source: s.source || source,
                option_count: optionCount, count: round,
            } });
        } catch { /* ignore */ }
    }

    /** The message was answered in words: answer_shown ends what build_started (or tweak_started) began. */
    async function buildAnswered(projectId, { userId, source, kind } = {}) {
        try {
            const t = now();
            let s = starts.get(projectId);
            if (s) starts.delete(projectId); else s = (await owners([projectId])).get(projectId) || {};
            emit('answer_shown', { userId: s.userId || userId || null, props: {
                duration_ms: Number.isFinite(s.at) ? t - s.at : undefined, build_kind: kind || s.kind, source: s.source || source,
            } });
        } catch { /* ignore */ }
    }

    /** The builder's notes went out with a build. Call before buildReady, which forgets how the build started. */
    function notesSent(projectId, { userId, source, unchanged } = {}) {
        try {
            const s = starts.get(projectId) || {};
            emit('notes_sent', { userId: s.userId || userId || null, props: { source: s.source || source, build_kind: s.kind, unchanged: unchanged === true } });
        } catch { /* ignore */ }
    }

    /** Next-step suggestions went out with a build (count only, never the words). Call before buildReady, like notesSent. */
    function nextStepsSent(projectId, { userId, source, count } = {}) {
        try {
            const s = starts.get(projectId) || {};
            emit('next_steps_sent', { userId: s.userId || userId || null, props: { source: s.source || source, build_kind: s.kind, count } });
        } catch { /* ignore */ }
    }

    const buildReady = (projectId, opts) => outcome('build_ready', projectId, opts);
    const buildFailed = (projectIds, opts) => outcome('build_failed', projectIds, opts);

    /** login: at most one per person per half hour (the web app registers on every page load). True when it should be emitted. */
    function loginDue(userId) {
        try {
            if (typeof userId !== 'string' || !userId) return false;
            const t = now();
            const last = logins.get(userId);
            if (last !== undefined && t - last < LOGIN_WINDOW_MS) return false;
            if (logins.size >= MAX_ENTRIES) { for (const [k, v] of logins) { if (t - v > LOGIN_WINDOW_MS) logins.delete(k); } while (logins.size >= MAX_ENTRIES) logins.delete(logins.keys().next().value); }
            logins.set(userId, t);
            return true;
        } catch { return false; }
    }

    return { buildStarted, planRequested, buildAsked, buildAnswered, notesSent, nextStepsSent, buildReady, buildFailed, loginDue, _sizes: () => ({ starts: starts.size, plans: plans.size, logins: logins.size }) };
}
