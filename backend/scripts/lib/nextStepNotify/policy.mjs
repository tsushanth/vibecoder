// Rules for next-step suggestion notifications. Pure functions on plain data, so the same code answers "who would get one" (dry run) and
// "who gets one" (send). Defaults agreed with the owner 2026-12-07 (they can change them): one notification per person per 7 days and per
// project per 14 days; a project is eligible when it finished a build in the last 90 days and its owner has not been active for 24 hours;
// a project stops after 3 notifications in a row that nobody opened.

export const DEFAULT_POLICY = Object.freeze({
    userCapDays: 7,
    projectCapDays: 14,
    projectWindowDays: 90,
    inactiveHours: 24,
    streakStop: 3,
    dailyCap: 40,      // notifications per UTC day, all people, push and email together
    perRunLimit: 20,   // notifications per run
    windowHours: 2,    // send within this many hours of the hour the person usually creates projects (UTC), either side
    bundleFetchesPerUser: 3, // files read per person per run when the newest projects have nothing to suggest
    userStreakStop: 3, // a person whose last 3 notifications (any app) were all ignored gets no more (owner rule 2026-12-16)
    quietStartHour: 21, // no notification between 21:00 and 08:00 in the person's own time zone, when it is known
    quietEndHour: 8,
});

/** First Android version that handles the data-only notice `next_step_suggest` (#340, shipped in 2.7.17 / 93). NEXT_STEPS_PUSH_MIN_VERSION overrides. */
export const DEFAULT_PUSH_MIN_VERSION = '2.7.17';

/**
 * NEXT_STEPS_NOTIFY_ENABLED: "true" = sending allowed now; an ISO time (e.g. 2026-12-17T17:00:00Z) = allowed from that moment on; anything else
 * (unset, off, false, a typo) = not allowed. Returns { allowed, startsAt } (startsAt: ms or null).
 */
export function sendWindow(raw, now) {
    const v = String(raw ?? '').trim();
    if (v === 'true') return { allowed: true, startsAt: null };
    if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2})?(\.\d+)?(Z|[+-]\d{2}:\d{2})$/.test(v)) {
        const t = Date.parse(v);
        if (Number.isFinite(t)) return { allowed: now >= t, startsAt: t };
    }
    return { allowed: false, startsAt: null };
}

/** The hour (0-23) in an IANA time zone, or null when the zone is unknown or invalid. */
export function localHour(now, tz) {
    if (typeof tz !== 'string' || !tz) return null;
    try { return Number(new Intl.DateTimeFormat('en-GB', { hour: '2-digit', hourCycle: 'h23', timeZone: tz }).format(new Date(now))); } catch { return null; }
}

/** True when it is night for the person (their zone known and the hour inside the quiet hours). Unknown zone: false (the usual-hours window applies). */
export function isNight(now, tz, policy = DEFAULT_POLICY) {
    const h = localHour(now, tz);
    if (h === null) return false;
    return policy.quietStartHour > policy.quietEndHour ? (h >= policy.quietStartHour || h < policy.quietEndHour) : (h >= policy.quietStartHour && h < policy.quietEndHour);
}

export const SKIP = Object.freeze({
    account_off: 'account switch is off',
    project_off: 'project switch is off',
    no_contact: 'no usable push token or email address',
    suppressed: 'email address is on the suppression list',
    recently_active: 'active in the last 24 hours',
    weekly_cap: 'a notification was sent in the last 7 days',
    same_day: 'got the weekly visitor summary in the last 20 hours',
    project_cap: 'this project had one in the last 14 days',
    streak_stop: '3 in a row were not opened',
    user_streak_stop: 'the person ignored their last 3 notifications',
    night: 'night in the person\'s time zone',
    email_off: 'email is not set up on this machine (no RESEND_API_KEY)',
    no_ideas: 'nothing left to suggest for the app',
    no_bundle: 'the stored files could not be read',
    no_project: 'no project finished a build in the last 90 days',
    outside_window: 'outside the hours the person usually builds',
    run_limit: 'this run is at its limit',
    daily_cap: 'the daily cap is reached',
});

const DAY = 86_400_000;
const HOUR = 3_600_000;
const counted = (row) => row.status === 'pending' || row.status === 'sent'; // a failed attempt does not use up a cap

/** Mail addresses we never write to: placeholders, Apple private relay, test accounts (same rule as the outreach dry run). */
export const emailUsable = (email) => typeof email === 'string' && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) && !/@example|privaterelay\.appleid\.com$|^puzzleverseai\+/i.test(email);

/** `a.b.c` >= `x.y.z`. Unknown or missing versions are not >= anything. */
export function versionAtLeast(have, min) {
    const parse = (v) => (typeof v === 'string' && /^\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(v) ? v.split('.').map(Number) : null);
    const a = parse(have); const b = parse(min);
    if (!a || !b) return false;
    for (let i = 0; i < 3; i++) if (a[i] !== b[i]) return a[i] > b[i];
    return true;
}

/**
 * How a person can be reached right now. Push first: an Android app that reports notifications allowed and runs a version that knows the
 * notice (`pushMinVersion`; unset means no Android push yet), or an iPhone token. Otherwise email when the address is usable.
 * @returns {'push_android'|'push_ios'|'email'|null}
 */
export function channelFor({ user, hasApns, reg, pushMinVersion, emailEnabled = true }) {
    if (hasApns) return 'push_ios';
    if (user?.fcm_token && reg?.enabled === true && pushMinVersion && versionAtLeast(reg.version, pushMinVersion)) return 'push_android';
    if (emailUsable(user?.email)) return emailEnabled ? 'email' : 'email_off';
    return null;
}

/** Notifications in a row, newest first, that nobody opened. Stops at the first opened one. Failed attempts are ignored. */
export function ignoredStreak(rows) {
    let n = 0;
    for (const r of [...rows].filter((x) => x.status === 'sent').sort((a, b) => String(b.created_at).localeCompare(String(a.created_at)))) {
        if (r.opened_at) break;
        n++;
    }
    return n;
}

export const withinDays = (iso, days, now) => !!iso && now - Date.parse(iso) < days * DAY;

/** The ideas already sent for a project (never repeated). */
export const shownIdeas = (rows) => [...new Set(rows.filter((r) => r.status === 'sent' || r.status === 'pending').flatMap((r) => r.idea_ids || []))];

/** The UTC hour a person most often creates projects (their usual building time), or null with no history. */
export function usualHourUtc(createdAts) {
    const counts = new Array(24).fill(0);
    let any = false;
    for (const c of createdAts) { const t = Date.parse(c); if (Number.isFinite(t)) { counts[new Date(t).getUTCHours()]++; any = true; } }
    if (!any) return null;
    return counts.indexOf(Math.max(...counts));
}

/** True when `now` is within `windowHours` of the usual hour (circular). No history: not inside (we do not guess). */
export function insideWindow(now, usualHour, windowHours) {
    if (usualHour === null) return false;
    const h = new Date(now).getUTCHours();
    const d = Math.abs(h - usualHour);
    return Math.min(d, 24 - d) <= windowHours;
}

export const dayKey = (now) => new Date(now).toISOString().slice(0, 10);
export const dedupeKey = (projectId, now) => `ns1:${projectId}:${dayKey(now)}`;

export { counted, DAY, HOUR };
