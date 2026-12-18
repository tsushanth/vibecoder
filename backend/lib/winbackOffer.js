// Win-back offer for Autopilot's Pro (docs/AUTOPILOT.md, docs/PRICING.md). Google Play's developer-determined offer "winback14" on the
// VibeBuild Pro base plans (14 days free, then the normal price, card required, tags winback14 + rc-ignore-offer). Play returns that offer
// to every app that asks; the app offers it only when GET /api/offers/winback answers eligible: true. Scored on request, no job, no email.
// Ported from ScribeAI (ai-notetaker-backend/src/services/winbackOffer.js, PR #265) and MeetingMind (PR #272).
//
// Nothing is offered while the Autopilot Pro gate is off (AUTOPILOT_PRO_GATE unset): there is nothing to buy yet. Then the answer is
// eligible:false, reason 'gate_off', and nothing is written.
//
// Rule (WINBACK_RULE, default 'wide': owner decision 2026-12-18):
//   autopilot  active on 3+ distinct UTC days in the last 28 (any app event) AND has a published app AND (switched Autopilot on in the
//              last 28 days, or has an Autopilot setting touched in them, or met the Autopilot Pro gate at least once in them)
//   wide       active on 3+ distinct UTC days in the last 28 AND has a published app
// Never offered to (both rules, as ScribeAI): anyone with any subscription row (paid now or before, or a free Pro week: a trial), our own
// accounts (lib/internalAccounts.js), accounts younger than 7 days, anyone who already took the offer, anyone first shown it more than
// 30 days ago (once per account). At most 10 accounts are shown it for the first time per UTC day.
// Holdout: 25% of tagged accounts, by sha256(userId + ":winback14"), get a grant row with arm 'holdout' and an offer_events 'holdout' row,
// but eligible: false, so the natural purchase rate can be compared later. force_eligible on a grant row (set by hand for a test
// account) skips the score and the holdout, never the paid rule.
// Usage and errors only: no rating or survey answer is read.
//
// Switch: WINBACK_OFFER=off turns it off for everyone (default on). Without the tables (migration 20261219000000_offer_grants) nobody
// is eligible.
import { createHash } from 'node:crypto';
import { autopilotConfig } from './autopilot.js';

export const WINBACK_TAG = 'winback14';
export const WINBACK_OFFER_ID = 'winback14';
export const HOLDOUT_PERCENT = 25;
export const MIN_ACTIVE_DAYS = 3;
export const MIN_ACCOUNT_AGE_DAYS = 7;
export const SHOW_WINDOW_DAYS = 30;
export const DAILY_NEW_OFFER_CAP = 10;
export const WINDOW_DAYS = 28;
export const RULES = Object.freeze(['autopilot', 'wide']);
export const CLIENT_EVENTS = Object.freeze(['offer_shown', 'offer_clicked', 'offer_accepted', 'offer_dismissed', 'purchase_failed']);
const DAY_MS = 86_400_000;
const OFF_WORDS = ['off', 'false', '0', 'no'];

export function winbackEnabled(env = process.env) {
    return !OFF_WORDS.includes(String(env.WINBACK_OFFER ?? '').trim().toLowerCase());
}
export function winbackRule(env = process.env) {
    const r = String(env.WINBACK_RULE ?? '').trim().toLowerCase();
    return RULES.includes(r) ? r : 'wide';
}

/** Deterministic: the same account is always in the same arm. */
export function holdoutArm(userId) {
    const n = parseInt(createHash('sha256').update(`${userId}:${WINBACK_TAG}`).digest('hex').slice(0, 8), 16);
    return n % 100 < HOLDOUT_PERCENT ? 'holdout' : 'offer';
}

/**
 * Pure decision. signals: { activeDays, published, autopilotUsed, gateHits, everPaid, accountAgeDays, internal }.
 * grant: the offer_grants row or null. newShowsToday: accounts in the offer arm first shown the offer today.
 * Returns { eligible, tagged, arm, reason }; tagged = passed the rule (a grant row is kept for it).
 */
export function decide(userId, s, grant, newShowsToday, { now = new Date(), enabled = true, gateOn = true, rule = 'wide' } = {}) {
    const arm = grant?.arm || holdoutArm(userId);
    const no = (reason, tagged = false) => ({ eligible: false, tagged, arm, reason });
    if (!enabled) return no('off');
    if (!gateOn) return no('gate_off');
    if (s.everPaid) return no('paid');
    if (grant?.accepted_at || grant?.purchase_offer_id) return no('offer_used', true);
    if (grant?.first_shown_at && now.getTime() - Date.parse(grant.first_shown_at) > SHOW_WINDOW_DAYS * DAY_MS) return no('already_offered', true);
    if (grant?.force_eligible) return { eligible: true, tagged: true, arm: 'offer', reason: 'eligible' };
    if (s.internal) return no('internal');
    if (s.accountAgeDays == null || s.accountAgeDays < MIN_ACCOUNT_AGE_DAYS) return no('account_too_new');
    if (s.activeDays < MIN_ACTIVE_DAYS) return no('not_frequent');
    if (!s.published) return no('not_published');
    if (rule === 'autopilot' && !s.autopilotUsed && !(s.gateHits >= 1)) return no('no_autopilot');
    if (arm === 'holdout') return no('holdout', true);
    if (!grant?.first_shown_at && newShowsToday >= DAILY_NEW_OFFER_CAP) return no('daily_cap', true);
    return { eligible: true, tagged: true, arm, reason: 'eligible' };
}

const tableMissing = (e) => !!e && (e.code === '42P01' || e.code === 'PGRST205');
const utcDay = (iso) => String(iso).slice(0, 10);
const must = (r, what) => { if (r.error) throw new Error(`${what} lookup failed: ${r.error.code || r.error.message || 'unknown'}`); return r.data || []; };

async function defaultGetUser(db, userId) {
    const { data, error } = await db.auth.admin.getUserById(userId);
    if (error) throw new Error(`account lookup failed: ${error.message}`);
    return data?.user || null;
}

export async function loadSignals(userId, { db, getUser = defaultGetUser, isInternal = async () => false, now = new Date() }) {
    const since = new Date(now.getTime() - WINDOW_DAYS * DAY_MS).toISOString();
    const [events, published, settings, sub, user] = await Promise.all([
        db.from('app_events').select('event, created_at').eq('user_id', userId).gte('created_at', since).limit(5000),
        db.from('projects').select('id').eq('creator_id', userId).not('published_url', 'is', null).limit(1),
        db.from('vibebuild_autopilot_settings').select('project_id').eq('user_id', userId).gte('updated_at', since).limit(1),
        db.from('user_subscriptions').select('user_id').eq('user_id', userId).limit(1),
        getUser(db, userId),
    ]);
    const ev = must(events, 'app_events');
    const created = user?.created_at ? Date.parse(user.created_at) : NaN;
    return {
        activeDays: new Set(ev.map((r) => utcDay(r.created_at))).size,
        published: must(published, 'projects').length > 0,
        autopilotUsed: ev.some((r) => r.event === 'autopilot_on') || (!tableMissing(settings.error) && must(settings, 'autopilot settings').length > 0),
        gateHits: ev.filter((r) => r.event === 'autopilot_gate_hit').length,
        everPaid: must(sub, 'user_subscriptions').length > 0,
        accountAgeDays: Number.isFinite(created) ? (now.getTime() - created) / DAY_MS : null,
        internal: await isInternal({ userId, email: user?.email || undefined }).catch(() => true), // unknown counts as ours: never offer on a failed check
    };
}

async function readGrant(db, userId) {
    const { data, error } = await db.from('offer_grants')
        .select('arm, first_shown_at, accepted_at, purchase_offer_id, force_eligible, shown_count')
        .eq('user_id', userId).eq('offer_tag', WINBACK_TAG).maybeSingle();
    if (tableMissing(error)) return 'missing';
    if (error) throw new Error(`offer_grants lookup failed: ${error.code || 'unknown'}`);
    return data || null;
}

async function newShowsToday(db, now) {
    const { data, error } = await db.from('offer_grants').select('user_id')
        .eq('offer_tag', WINBACK_TAG).eq('arm', 'offer').gte('first_shown_at', `${utcDay(now.toISOString())}T00:00:00.000Z`).limit(1000);
    if (error) throw new Error(`offer_grants count failed: ${error.code || 'unknown'}`);
    return (data || []).length;
}

/**
 * The service, bound to a service-role client. Every function is safe to call on a request: it never throws.
 * @param {{ getClient: () => any, getUser?: Function, isInternal?: Function, env?: object, now?: () => Date, log?: (m: string) => void }} deps
 */
export function createWinbackOffer({ getClient, getUser = defaultGetUser, isInternal = async () => false, env = process.env, now = () => new Date(), log = (m) => console.warn(m) }) {
    async function logEvent(db, userId, arm, event, metadata = {}) {
        const { error } = await db.from('offer_events').insert({ user_id: userId, offer_tag: WINBACK_TAG, arm, event, metadata });
        if (error) log(`[winback] could not store an event code=${error.code || 'unknown'}`);
    }

    /** Scores the account now, keeps the grant row of a tagged account, and logs the holdout once. */
    async function eligibility(userId) {
        const fallback = (reason) => ({ eligible: false, offerTag: WINBACK_TAG, arm: holdoutArm(userId), reason });
        if (!winbackEnabled(env)) return fallback('off');
        if (!autopilotConfig(env).proGate) return fallback('gate_off');
        const t = now();
        try {
            const db = getClient();
            const grant = await readGrant(db, userId);
            if (grant === 'missing') return fallback('off');
            const signals = await loadSignals(userId, { db, getUser, isInternal, now: t });
            const d = decide(userId, signals, grant, grant?.first_shown_at ? 0 : await newShowsToday(db, t), { now: t, rule: winbackRule(env) });
            if (d.tagged && !grant) {
                const { error } = await db.from('offer_grants').insert({ user_id: userId, offer_tag: WINBACK_TAG, arm: d.arm, first_scored_at: t.toISOString() });
                if (!error && d.arm === 'holdout') {
                    await logEvent(db, userId, 'holdout', 'holdout', { active_days: signals.activeDays, autopilot: signals.autopilotUsed, gate_hits: signals.gateHits, rule: winbackRule(env) });
                } else if (error && error.code !== '23505') { // 23505: a parallel request stored it (and logged the holdout) first
                    log(`[winback] could not store a grant code=${error.code || 'unknown'}`);
                    return fallback('unknown_usage');
                }
            }
            return { eligible: d.eligible, offerTag: WINBACK_TAG, arm: d.arm, reason: d.reason };
        } catch (e) {
            log(`[winback] eligibility check failed: ${String(e?.message || e).slice(0, 120)}`);
            return fallback('unknown_usage');
        }
    }

    /** A step the app reports. Only for an account with a grant row; anything else is ignored (returns false). */
    async function recordClientEvent(userId, event, metadata = {}) {
        if (!CLIENT_EVENTS.includes(event)) return false;
        try {
            const db = getClient();
            const g = await readGrant(db, userId).catch(() => null);
            if (!g || g === 'missing') return false;
            const at = now().toISOString();
            const patch = { updated_at: at };
            if (event === 'offer_shown') {
                patch.last_shown_at = at;
                patch.shown_count = (g.shown_count || 0) + 1;
                if (!g.first_shown_at) patch.first_shown_at = at;
            }
            if (event === 'offer_accepted') patch.accepted_at = at;
            await db.from('offer_grants').update(patch).eq('user_id', userId).eq('offer_tag', WINBACK_TAG);
            await logEvent(db, userId, g.arm, event, metadata);
            return true;
        } catch (e) {
            log(`[winback] could not record an event: ${String(e?.message || e).slice(0, 120)}`);
            return false;
        }
    }

    return { eligibility, recordClientEvent };
}
