// Decides, for every person with a recently finished app, whether a notification goes out now and what it says. No sending, no writes:
// everything it needs comes through `store` (scripts/lib/nextStepNotify/store.mjs), so tests and the dry run use the same code.
import { readTextFiles } from '../../../lib/bundleZip.js';
import { isHiddenName } from '../../../lib/hiddenFiles.js';
import { suggestNextSteps } from '../../../lib/vendor/nextsteps.js';
import { DEFAULT_POLICY, SKIP, channelFor, ignoredStreak, withinDays, shownIdeas, usualHourUtc, insideWindow, isNight, counted, dedupeKey, HOUR, DAY } from './policy.mjs';

const TEXT_FILE = /\.(html?|css|js|mjs|json|svg)$/i;

/** { path: text } of an app's own files from its stored zip, or null when the zip cannot be read. */
export function filesFromBundle(bundle) {
    const r = readTextFiles(bundle, (name) => TEXT_FILE.test(name) && !isHiddenName(name));
    if (r.status !== 'ok') return null;
    return Object.fromEntries(r.files.map((f) => [f.name, f.text]));
}

/** Up to 3 closed-list ideas for one stored project, leaving out `exclude`. null when the files cannot be read. */
export function ideasForBundle(bundle, request, exclude = []) {
    const files = filesFromBundle(bundle);
    if (!files) return null;
    return suggestNextSteps({ files, request: request || '', exclude });
}

const bump = (o, k) => { o[k] = (o[k] || 0) + 1; };

/**
 * @param {object} a
 * @param {object} a.store                    see store.mjs
 * @param {number} a.now                      ms
 * @param {object} [a.policy]
 * @param {(email:string)=>boolean} a.isSuppressed
 * @param {string} [a.pushMinVersion]         Android app version that handles the notice; unset = no Android push
 * @param {boolean} [a.respectWindow]         only inside the person's usual building hours (default true)
 * @param {boolean} [a.ignoreActivity]        simulation of later days: treat everyone as inactive
 * @param {number} [a.alreadyToday]           notifications already used today (daily cap)
 * @param {boolean} [a.emailEnabled]         false = people reachable only by email are skipped (email_off); default true
 * @returns {Promise<{decisions: object[], users: object, projects: object, channels: object}>}
 */
export async function planRun({ store, now, policy = DEFAULT_POLICY, isSuppressed = () => false, pushMinVersion, respectWindow = true, ignoreActivity = false, alreadyToday = 0, emailEnabled = true }) {
    const since = new Date(now - policy.projectWindowDays * DAY).toISOString();
    const projects = await store.projects({ sinceIso: since });
    const byUser = new Map();
    for (const p of projects) { if (!byUser.has(p.creator_id)) byUser.set(p.creator_id, []); byUser.get(p.creator_id).push(p); }
    const ids = [...byUser.keys()];
    const [users, apns, regs, active, log, prefs] = await Promise.all([
        store.users(ids), store.apns(ids), store.pushReg(ids),
        ignoreActivity ? new Set() : store.activeSince(ids, new Date(now - policy.inactiveHours * HOUR).toISOString()),
        store.log(ids, new Date(now - Math.max(policy.userCapDays, policy.projectCapDays) * DAY - 120 * DAY).toISOString()),
        typeof store.prefs === 'function' ? store.prefs(ids) : new Map(), // user -> { lang, tz } (newest the app reported; either may be missing)
    ]);
    const logBy = new Map(); // user -> rows
    for (const r of log) { if (!logBy.has(r.user_id)) logBy.set(r.user_id, []); logBy.get(r.user_id).push(r); }

    const userReasons = {}; const projectReasons = {}; const channels = { push_android: 0, push_ios: 0, email: 0 };
    const decisions = [];
    // Newest builders first: they are the likeliest to come back.
    const order = ids.sort((a, b) => String(byUser.get(b)[0].updated_at).localeCompare(String(byUser.get(a)[0].updated_at)));
    let budget = Math.max(0, Math.min(policy.perRunLimit, policy.dailyCap - alreadyToday));

    for (const userId of order) {
        const u = users.get(userId);
        const mine = byUser.get(userId); // newest first
        const skip = (reason, extra = {}) => { bump(userReasons, reason); decisions.push({ userId, projectId: mine[0].id, decision: 'skip', reason, ...extra }); };
        if (!u) { skip('no_contact'); continue; }
        if (u.suggestion_notifications_enabled === false) { skip('account_off'); continue; }
        const channel = channelFor({ user: u, hasApns: apns.has(userId), reg: regs.get(userId), pushMinVersion, emailEnabled });
        if (!channel) { skip('no_contact'); continue; }
        if (channel === 'email_off') { skip('email_off'); continue; }
        const pref = prefs.get(userId) || {};
        if (channel === 'email' && isSuppressed(u.email)) { skip('suppressed', { channel }); continue; }
        if (active.has(userId)) { skip('recently_active', { channel }); continue; }
        const all = logBy.get(userId) || [];
        // Rows of other message types (the weekly visitor summary) do not count toward these caps or streaks, but nobody gets two notices
        // from this job within 20 hours.
        const rows = all.filter((r) => !r.kind || r.kind === 'next_step');
        if (all.some((r) => r.kind && r.kind !== 'next_step' && counted(r) && now - Date.parse(r.created_at) < 20 * HOUR)) { skip('same_day', { channel }); continue; }
        if (rows.some((r) => counted(r) && withinDays(r.created_at, policy.userCapDays, now))) { skip('weekly_cap', { channel }); continue; }
        if (ignoredStreak(rows) >= policy.userStreakStop) { skip('user_streak_stop', { channel }); continue; }
        if (isNight(now, pref.tz, policy)) { skip('night', { channel }); continue; }
        if (respectWindow && !insideWindow(now, usualHourUtc(mine.map((p) => p.created_at)), policy.windowHours)) { skip('outside_window', { channel }); continue; }

        // The person is reachable and due. Take the newest project that passes its own checks and still has something to suggest.
        let chosen = null; let lastReason = 'no_project'; let reads = 0;
        for (const p of mine) {
            const prows = rows.filter((r) => r.project_id === p.id);
            let why = null;
            if (p.suggestions_enabled === false) why = 'project_off';
            else if (prows.some((r) => counted(r) && withinDays(r.created_at, policy.projectCapDays, now))) why = 'project_cap';
            else if (ignoredStreak(prows) >= policy.streakStop) why = 'streak_stop';
            if (!why) {
                if (reads >= policy.bundleFetchesPerUser) { why = 'no_ideas'; }
                else {
                    reads++;
                    const src = await store.bundle(p.id);
                    if (!src?.bundle) why = 'no_bundle';
                    else {
                        const ideas = ideasForBundle(src.bundle, src.initial_prompt, shownIdeas(prows));
                        if (ideas === null) why = 'no_bundle';
                        else if (!ideas.length) why = 'no_ideas';
                        else chosen = { project: p, ideas, streak: ignoredStreak(prows) };
                    }
                }
            }
            if (chosen) break;
            bump(projectReasons, why); lastReason = why;
        }
        if (!chosen) { skip(lastReason, { channel }); continue; }
        if (budget <= 0) { skip(alreadyToday >= policy.dailyCap ? 'daily_cap' : 'run_limit', { channel, projectId: chosen.project.id }); continue; }
        budget--; bump(channels, channel);
        decisions.push({ userId, projectId: chosen.project.id, decision: 'send', channel: channel === 'email' ? 'email' : 'push', pushKind: channel, ideas: chosen.ideas, ignoredStreak: chosen.streak, dedupeKey: dedupeKey(chosen.project.id, now), lang: pref.lang || 'en', appName: chosen.project.title || null });
    }
    return { decisions, users: userReasons, projects: projectReasons, channels };
}

/**
 * What a first week would look like at the current caps: runs the plan once a day for `days` days against an in-memory copy of the log
 * (each planned notification becomes a sent, unopened row). People active in the last 24 hours are only skipped on the first day.
 * Nothing is written anywhere.
 */
export async function simulate({ store, now, days = 7, policy = DEFAULT_POLICY, ...rest }) {
    const added = [];
    const overlay = { ...store, log: async (ids, sinceIso) => [...(await store.log(ids, sinceIso)), ...added.filter((r) => ids.includes(r.user_id))] };
    const perDay = []; const perUser = new Set(); const perProject = new Set(); const channels = { push_android: 0, push_ios: 0, email: 0 };
    for (let d = 0; d < days; d++) {
        const t = now + d * DAY;
        // One planned run per day stands for the day's hourly runs: its limit is the day's cap, and the "usual building hours" check is off
        // (over a day every person's hours come round).
        const res = await planRun({ store: overlay, now: t, ...rest, policy: { ...policy, perRunLimit: policy.dailyCap }, respectWindow: false, ignoreActivity: d > 0 || rest.ignoreActivity, alreadyToday: 0 });
        const sends = res.decisions.filter((x) => x.decision === 'send');
        for (const s of sends) {
            added.push({ id: `sim-${added.length}`, user_id: s.userId, project_id: s.projectId, idea_ids: s.ideas.map((i) => i.id), channel: s.channel, status: 'sent', created_at: new Date(t).toISOString(), opened_at: null });
            perUser.add(s.userId); perProject.add(s.projectId); bump(channels, s.pushKind);
        }
        perDay.push({ day: d, sends: sends.length, skips: res.users });
    }
    return { days, perDay, people: perUser.size, projects: perProject.size, channels };
}
