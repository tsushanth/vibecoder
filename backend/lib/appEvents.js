// First-party usage events (table app_events). Answers "where do people drop off and why" without any third-party SDK.
//
// Rules this module enforces in code, not by convention:
//   - the event name must be on EVENTS;
//   - props are copied key by key through a validator per key (a closed enum, a bounded number or a boolean), so a prompt, an
//     email, an error message or any other free text cannot be stored even if a caller passes it by mistake;
//   - user_id must look like an id (letters, digits, `_ . : -`), so an email address is refused;
//   - emit() never throws and never makes the caller wait: it validates, hands the insert to the background with a timeout,
//     drops the event when too many inserts are already pending, and backs off when the table is missing (migration not applied).

import { REFUSAL_REASONS } from './refusalReasons.js';

export const EVENTS = Object.freeze([
    'signup_completed',
    'login',
    'build_started',
    'build_ready',
    'build_failed',
    'build_refused', // a build, retry, tweak or fork the API refused before doing it (lib/buildRefusal.js), with props.reason
    'tweak_started',
    'tweak_ready',
    'tweak_failed',
    'publish',
    'unpublish',
    'rate_limited',
    'paywall_or_cap_shown',
    'project_deleted',
    'account_deleted',
    'first_build_survey',
    // Chat-channel promotion inside the app (Telegram banner, Create card, post-build button, Account row). One row per
    // impression / tap / dismissal, with props.surface and props.lang. Written by POST /api/events/promo.
    'promo_impression',
    'promo_tap',
    'promo_dismiss',
    // Return and reach. app_open: a signed-in person's first request of a UTC day (lib/activity.js). push_token_registered:
    // an app uploaded its device token. push_result: what happened to one notice (services/pushService.js). push_opened: a notice was tapped.
    'app_open',
    'push_token_registered',
    'push_result',
    'push_opened',
    // Return loop (docs/analytics.md, "Return loop events"). Client actions arrive through POST /api/events/client; the rest are
    // written by the server. None of them carries free text: ids, closed lists and bounded numbers only.
    'project_opened',        // a creator opened one of their apps (props.project_id, surface)
    'share_clicked',         // a share action on a published app (method, surface, project_id)
    'link_copied',           // the live address was copied (project_id, surface)
    'visitor_kit_shown',     // the first-visitor kit was on screen (project_id, visits_bucket)
    'door_shown',            // a button for a feature that is not built yet was on screen (door, surface)
    'door_clicked',          // ... and was tapped
    'apk_export_started',    // Android export of an app (project_id)
    'apk_export_ready',
    'apk_export_failed',
    'app_visit',             // a person loaded a published app (is_owner, referrer_kind, project_id); written by the deploy server
    'custom_domain_add_clicked',
    'custom_domain_verified',
    'tracked_link_clicked',  // a signed one-way update link was followed (campaign, channel); user_id comes from the signed link
    'return_mail_sent',      // one update email was accepted by the mail provider (campaign)
    'return_mail_unsubscribed',
    'return_mail_suppressed', // bounce or complaint reported by the mail provider (mail_reason)
]);
const EVENT_SET = new Set(EVENTS);

export const SOURCES = Object.freeze(['web', 'android', 'ios', 'api', 'telegram', 'sms', 'whatsapp']);
export const PROMPT_LENGTH_BUCKETS = Object.freeze(['lt40', '40_99', '100_249', '250_799', '800plus']);
export const BUILD_KINDS = Object.freeze(['new', 'retry', 'tweak', 'fork']);
// Which limit was hit (rate_limited) or which plan gate was shown (paywall_or_cap_shown).
export const CAPS = Object.freeze([
    'hourly_generation', 'daily_generations', 'tweaks_per_project', 'plan_hourly', 'worker_busy', 'worker_quota',
    'tweak_tier', 'private_tier', 'fork_tier',
    // Cost guard (lib/costGuard.js, lib/costDecisions.js): refused in enforce mode, WOULD be refused in report mode (props.mode).
    'ip_limit', 'user_hourly', 'user_daily', 'daily_capacity', 'paused', 'budget_unavailable', 'auth_required', 'identity_mismatch', 'auth_unavailable', 'plan',
]);
export const GUARD_ROUTES = Object.freeze(['generate', 'retry', 'tweak', 'plan', 'ideas', 'apk', 'revert', 'save', 'fork', 'read', 'preview', 'register']);
export const GUARD_MODES = Object.freeze(['report', 'enforce']);
// Where a channel promotion was shown. The start payloads the bot sees for the same surfaces: banner=app, create_card=app_card,
// post_build=app_build, account_row=app_settings, web_home=web_home, web_connect=web_connect (the two web ones are measured in Gaugemint).
export const PROMO_SURFACES = Object.freeze(['banner', 'create_card', 'post_build', 'account_row', 'web_home', 'web_connect']);
export const SURVEY_CHOICES = Object.freeze(['game_or_fun', 'personal_tool', 'work_or_business', 'learning', 'just_trying', 'something_else', 'dismissed']);
// Short machine codes only: the build-failure classes (lib/buildFailure.js FAIL_CLASS) plus a few transport outcomes.
export const ERROR_CODES = Object.freeze([
    'DISPATCH_ERROR', 'WORKER_ERROR', 'NO_RESULT', 'PLAN_LLM', 'TIMEOUT_STUCK', 'RETRY_EXHAUSTED', 'UNKNOWN',
    'TIMEOUT', 'WORKER_HTTP', 'SAVE_FAILED',
]);

// Return loop closed lists.
export const SHARE_METHODS = Object.freeze(['link', 'qr', 'system', 'whatsapp']);
export const DOORS = Object.freeze(['domain', 'play_listing', 'database_login', 'payments', 'whatsapp_notify', 'client_folder', 'apk_export']);
export const PROJECT_SURFACES = Object.freeze(['home_list', 'project_page', 'visitor_kit', 'publish_dialog', 'email', 'direct_link']);
export const REFERRER_KINDS = Object.freeze(['none', 'search', 'social', 'messaging', 'other', 'self']);
export const VISITS_BUCKETS = Object.freeze(['zero', '1_9', '10plus']);
export const AGE_BUCKETS = Object.freeze(['same_day', 'd1_3', 'd4plus']);
// Tracked one-way updates. A campaign is a code constant, never a caller-supplied string, so nothing free-form is stored.
export const RETURN_CAMPAIGNS = Object.freeze(['lapsed_visits', 'lapsed_edit']);
export const RETURN_CHANNELS = Object.freeze(['email', 'push', 'telegram']);
export const MAIL_REASONS = Object.freeze(['bounced', 'complained', 'unsubscribed']);

export const PUSH_KINDS = Object.freeze(['build_ready', 'build_failed', 'other']);
export const PUSH_OUTCOMES = Object.freeze(['sent', 'failed', 'unregistered', 'not_configured', 'no_token']);

const oneOf = (list) => { const s = new Set(list); return (v) => (typeof v === 'string' && s.has(v) ? v : undefined); };
const intIn = (lo, hi) => (v) => {
    if (typeof v !== 'number' || !Number.isFinite(v)) return undefined;
    const n = Math.round(v);
    return n >= lo && n <= hi ? n : undefined;
};
const bool = (v) => (typeof v === 'boolean' ? v : undefined);

const DAY_MS = 24 * 60 * 60 * 1000;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
// One validator per allowed prop key. A key that is not here is dropped; a value that fails its validator is dropped.
const PROP_VALIDATORS = Object.freeze({
    duration_ms: (v) => { const n = intIn(0, Number.MAX_SAFE_INTEGER)(v); return n === undefined ? undefined : Math.min(n, DAY_MS); }, // clamped: a stuck build is "at least a day", not a bad row
    status: intIn(100, 599),
    error_code: oneOf(ERROR_CODES),
    source: oneOf(SOURCES),
    plan_step_skipped: bool,
    prompt_length_bucket: oneOf(PROMPT_LENGTH_BUCKETS),
    build_kind: oneOf(BUILD_KINDS),
    reason: oneOf(Object.keys(REFUSAL_REASONS)),
    cap: oneOf(CAPS),
    route: oneOf(GUARD_ROUTES),
    mode: oneOf(GUARD_MODES),
    count: intIn(1, 1_000_000),
    choice: oneOf(SURVEY_CHOICES),
    surface: oneOf([...PROMO_SURFACES, ...PROJECT_SURFACES]),
    push_kind: oneOf(PUSH_KINDS),
    push_outcome: oneOf(PUSH_OUTCOMES),
    notifications_enabled: bool,
    app_version: (v) => (typeof v === 'string' && /^\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(v) ? v : undefined),
    project_id: (v) => (typeof v === 'string' && UUID.test(v) ? v.toLowerCase() : undefined),
    method: oneOf(SHARE_METHODS),
    door: oneOf(DOORS),
    is_owner: bool,
    referrer_kind: oneOf(REFERRER_KINDS),
    visits_bucket: oneOf(VISITS_BUCKETS),
    age_bucket: oneOf(AGE_BUCKETS),
    republish: bool,
    campaign: oneOf(RETURN_CAMPAIGNS),
    channel: oneOf(RETURN_CHANNELS),
    returned_via: oneOf(RETURN_CAMPAIGNS), // on app_open: which tracked update brought the person back
    mail_reason: oneOf(MAIL_REASONS),
    lang: (v) => (typeof v === 'string' && /^(?:[a-z]{2}|zh-(?:TW|HK))$/.test(v) ? v : undefined), // the UI language the person saw, two letters
});
export const PROP_KEYS = Object.freeze(Object.keys(PROP_VALIDATORS));

const ID = /^[A-Za-z0-9_.:-]{1,64}$/;
const cleanId = (v) => (typeof v === 'string' && ID.test(v) ? v : null);

/** The size bucket for a prompt's length. Only the bucket is ever stored. */
export function promptLengthBucket(length) {
    if (!Number.isFinite(length) || length < 0) return undefined;
    if (length < 40) return 'lt40';
    if (length < 100) return '40_99';
    if (length < 250) return '100_249';
    if (length < 800) return '250_799';
    return '800plus';
}

/** Coarse age of a project at publish time: the same day, 1 to 3 days, or older. Only the bucket is stored. */
export function projectAgeBucket(createdAt, nowMs = Date.now()) {
    const t = Date.parse(createdAt);
    if (!Number.isFinite(t)) return undefined;
    const days = (nowMs - t) / DAY_MS;
    if (days < 1) return 'same_day';
    return days < 4 ? 'd1_3' : 'd4plus';
}

/** Which client made the request: web, android, ios or api (anything else). */
export function sourceFromRequest(req) {
    const header = String(req?.headers?.['x-client-platform'] ?? '').trim().toLowerCase();
    if (header === 'web' || header === 'android' || header === 'ios') return header;
    const ua = String(req?.headers?.['user-agent'] ?? '');
    if (/okhttp|dalvik/i.test(ua)) return 'android';
    if (/cfnetwork|darwin/i.test(ua)) return 'ios';
    if (/^mozilla\//i.test(ua)) return 'web';
    return 'api';
}

const CHAT_CHANNELS = new Set(['telegram', 'sms', 'whatsapp']);
/**
 * Where a NEW build came from, for projects.source_channel and the build events: a chat channel named in the body (the bots set
 * it; analytics only, never used for any decision), else the app's own `x-platform` header (android/ios/web), else sourceFromRequest.
 */
export function channelFromRequest(req) {
    const body = typeof req?.body?.source === 'string' ? req.body.source.trim().toLowerCase() : '';
    if (CHAT_CHANNELS.has(body)) return body;
    const header = String(req?.headers?.['x-platform'] ?? '').trim().toLowerCase();
    if (header === 'web' || header === 'android' || header === 'ios') return header;
    return sourceFromRequest(req);
}

/** Copies only allow-listed keys whose values pass their validator. Never throws. */
export function cleanProps(raw) {
    const out = {};
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return out;
    for (const key of PROP_KEYS) {
        if (!Object.prototype.hasOwnProperty.call(raw, key)) continue;
        const v = PROP_VALIDATORS[key](raw[key]);
        if (v !== undefined) out[key] = v;
    }
    return out;
}

/** The row to insert, or null when the event is not allow-listed. user_id/anon_id that do not look like ids become null. */
export function buildRow({ event, userId, anonId, props }) {
    if (typeof event !== 'string' || !EVENT_SET.has(event)) return null;
    return { user_id: cleanId(userId), anon_id: cleanId(anonId), event, props: cleanProps(props) };
}

const MISSING_TABLE = (error) => error && (error.code === '42P01' || error.code === 'PGRST205' || /app_events.*(does not exist|schema cache)|could not find the table/i.test(String(error.message || '')));

/**
 * @param {{ getClient: () => any, timeoutMs?: number, maxInFlight?: number, backoffMs?: number, enabled?: () => boolean, log?: Console }} deps
 */
export function createAppEvents({ getClient, timeoutMs = 2000, maxInFlight = 50, maxClientInFlight = 10, backoffMs = 60_000, enabled = () => true, log = console } = {}) {
    let inFlight = 0;
    let clientInFlight = 0; // events reported by the apps (opts.pool = 'client') have their own small pool, so a burst of them cannot crowd out build events
    let backoffUntil = 0;
    let warnedMissing = false;
    let warnedError = false;

    /**
     * Awaitable version, used where the outcome matters (the first-build survey). Never throws.
     * @returns {Promise<{ok: boolean, reason?: 'invalid'|'disabled'|'backoff'|'duplicate'|'timeout'|'error'}>}
     */
    async function record(event, { userId, anonId, props } = {}) {
        let timer;
        try {
            const row = buildRow({ event, userId, anonId, props });
            if (!row) return { ok: false, reason: 'invalid' };
            if (!enabled()) return { ok: false, reason: 'disabled' };
            if (Date.now() < backoffUntil) return { ok: false, reason: 'backoff' };
            const client = getClient();
            if (!client) return { ok: false, reason: 'disabled' };

            const ctl = new AbortController();
            timer = setTimeout(() => ctl.abort(), timeoutMs);
            timer.unref?.();
            let q = client.from('app_events').insert(row);
            if (typeof q?.abortSignal === 'function') q = q.abortSignal(ctl.signal);
            const timedOut = new Promise((resolve) => ctl.signal.addEventListener('abort', () => resolve({ error: { code: 'TIMEOUT' } })));
            const { error } = (await Promise.race([Promise.resolve(q), timedOut])) || {};
            if (!error) return { ok: true };
            if (error.code === 'TIMEOUT') return { ok: false, reason: 'timeout' };
            if (error.code === '23505') return { ok: false, reason: 'duplicate' };
            if (MISSING_TABLE(error)) {
                backoffUntil = Date.now() + backoffMs;
                if (!warnedMissing) { warnedMissing = true; log.warn('[app-events] app_events table is not available (migration not applied?); events are skipped'); }
                return { ok: false, reason: 'error' };
            }
            if (!warnedError) { warnedError = true; log.warn(`[app-events] insert failed code=${error.code || 'none'}`); }
            return { ok: false, reason: 'error' };
        } catch (e) {
            if (!warnedError) { warnedError = true; log.warn(`[app-events] insert failed: ${e?.name || 'error'}`); }
            return { ok: false, reason: 'error' };
        } finally {
            if (timer) clearTimeout(timer);
        }
    }

    /** Fire and forget: returns immediately, never throws, never waits for the database. */
    function emit(event, opts) {
        try {
            const fromClient = opts?.pool === 'client';
            if (fromClient ? clientInFlight >= maxClientInFlight : inFlight >= maxInFlight) return;
            if (!EVENT_SET.has(event) || !enabled()) return;
            if (fromClient) clientInFlight++; else inFlight++;
            record(event, opts).catch(() => {}).finally(() => { if (fromClient) clientInFlight--; else inFlight--; });
        } catch { /* an event must never break the request that produced it */ }
    }

    /** Deletes every event of one user (account deletion). Best effort and never throws; true when the delete ran without error. */
    async function deleteForUser(userId) {
        try {
            const id = cleanId(userId);
            const client = getClient();
            if (!id || !client || !enabled()) return false;
            const { error } = await client.from('app_events').delete().eq('user_id', id);
            if (error && !MISSING_TABLE(error)) log.warn(`[app-events] could not delete a user's events code=${error.code || 'none'}`);
            return !error || !!MISSING_TABLE(error);
        } catch { return false; }
    }

    return { emit, record, deleteForUser, _state: () => ({ inFlight, backoffUntil }), _resetForTests: () => { backoffUntil = 0; warnedMissing = false; warnedError = false; } };
}
