// Second message type of the notification job: a weekly "your apps got N visitors" summary for creators whose published apps had at
// least one visit in the last 7 days. It has its OWN wording, its own approval fingerprint (WEEKLY_VISITORS_WORDING_OK) and its own
// switch (WEEKLY_VISITORS_ENABLED), so adding it changes neither the next-step wording fingerprint nor whether next-step notices send.
// DRAFT: nothing here is approved by the owner; with the defaults it is only shown in the dry run. Wording polished 2026-12-16 (short, names the
// creator's most visited app). English only: there are no app strings for it yet, so it is not translated.
// WEEKLY_VISITORS_ENABLED takes "true" or an ISO start time (like NEXT_STEPS_NOTIFY_ENABLED); WEEKLY_VISITORS_WORDING_OK must equal
// visitorsWordingHash() (the owner's approval of exactly this text).
//
// It shares the job's log table (next_step_notifications, column `kind` = 'weekly_visitors', migration 20261217000000), the account switch
// (users.suggestion_notifications_enabled), the app switch (projects.suggestions_enabled: an app switched off is left out of the counts),
// the signed stop links, the suppression list and the stop files. It never goes to a person who got any notice from this job in the last
// 20 hours, and the next-step plan skips a person who got a summary in that window, so nobody gets both on the same day.
//
// Counts come from vibebuild_app_visits (one number per published app per UTC day, no visitor data).
import { createHash } from 'node:crypto';
import { signToken } from '../../../lib/nextStepToken.js';
import { POSTAL_ADDRESS } from '../unsubscribe.mjs';
import { channelFor, emailUsable, withinDays, insideWindow, usualHourUtc, counted, sendWindow, DAY, HOUR } from './policy.mjs';

export const KIND = 'weekly_visitors';

export const VISITORS_POLICY = Object.freeze({
    capDays: 7,          // at most one summary per person per 7 days
    sameDayHours: 20,    // no summary within 20 hours of any other notice from this job (and the reverse, in plan.mjs)
    minVisits: 1,        // visits in the last 7 days across the person's apps
    maxApps: 3,          // apps named in the summary
    dailyCap: 40,
    perRunLimit: 20,
    windowHours: 2,
});

export const VISITORS_SKIP = Object.freeze({
    account_off: 'account switch is off',
    no_contact: 'no usable email address (Android push for this notice is off unless WEEKLY_VISITORS_PUSH_MIN_VERSION is set)',
    suppressed: 'email address is on the suppression list',
    weekly_cap: 'a summary was sent in the last 7 days',
    same_day: 'another notice from this job in the last 20 hours',
    no_visits: 'no visits in the last 7 days on apps with the switch on',
    outside_window: 'outside the hours the person usually builds',
    run_limit: 'this run is at its limit',
    daily_cap: 'the daily cap is reached',
});

const visits = (n) => (n === 1 ? '1 visit' : `${n} visits`);
/** `app` is the creator's most visited app (cleaned title) or empty: the headline names it when known. */
export const VISITORS_WORDING = Object.freeze({
    pushTitle: (n, app) => (app ? `${app}: ${visits(n)} this week` : `Your apps: ${visits(n)} this week`),
    pushBody: 'Tap to see your app.',
    emailSubject: (n, app) => (app ? `${app}: ${visits(n)} this week` : `Your apps: ${visits(n)} this week`),
    emailIntro: (n) => (n === 1 ? 'Your apps were opened 1 time in the last 7 days.' : `Your apps were opened ${n} times in the last 7 days.`),
    changeUp: (d) => `${d} more than the week before.`,
    changeDown: (d) => `${d} fewer than the week before.`,
    changeSame: 'The same as the week before.',
    appLine: visits,
    emailTip: 'Share the link again to get more visitors.',
    emailButton: 'See your app',
    footerWhy: 'Sent at most once a week because you published an app on VibeBuild.',
    footerStopAll: 'Stop these emails',
});

/** Fingerprint of every word above (functions with sample arguments). Separate from wordingHash() in wording.mjs. */
export function visitorsWordingHash() {
    const parts = Object.entries(VISITORS_WORDING).map(([k, v]) => `${k}=${typeof v === 'function' ? `${v(1)}|${v(3)}` : v}`);
    return createHash('sha256').update(`weekly_visitors\n${parts.join('\n')}`).digest('hex').slice(0, 16);
}

const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const cleanTitle = (t) => String(t || '').replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 60) || 'Your app';
/** The most visited app's name for a headline: one line, no links, at most 40 characters; '' when unknown. */
export function headlineApp(apps) {
    const t = String(apps?.[0]?.title || '').replace(/[\u0000-\u001f\u007f<>]/g, ' ').replace(/https?:\/\/\S+|www\.\S+/gi, ' ').replace(/\s+/g, ' ').trim();
    if (!t) return '';
    return [...t].length > 40 ? `${[...t].slice(0, 39).join('').trim()}…` : t;
}

export function changeLine(total, previous) {
    if (!Number.isInteger(previous)) return null;
    const d = total - previous;
    return d > 0 ? VISITORS_WORDING.changeUp(d) : d < 0 ? VISITORS_WORDING.changeDown(-d) : VISITORS_WORDING.changeSame;
}

/** @returns {{subject, text, html}} apps: [{ title, visits }] (the creator's own app titles; escaped in HTML). */
export function buildVisitorsEmail({ total, previous, apps, openUrl, stopAllUrl, postalAddress }) {
    const change = changeLine(total, previous);
    const lines = apps.map((a) => `- ${cleanTitle(a.title)}: ${VISITORS_WORDING.appLine(a.visits)}`);
    const text = [
        VISITORS_WORDING.emailIntro(total), ...(change ? [change] : []), '', ...lines, '', VISITORS_WORDING.emailTip, '', `${VISITORS_WORDING.emailButton}: ${openUrl}`, '',
        '--', VISITORS_WORDING.footerWhy, `${VISITORS_WORDING.footerStopAll}: ${stopAllUrl}`, postalAddress, '',
    ].join('\n');
    const html = `<div style="font-family:system-ui,sans-serif;max-width:480px;margin:0 auto;padding:24px;color:#111827">`
        + `<p style="margin:0 0 8px">${esc(VISITORS_WORDING.emailIntro(total))}</p>`
        + (change ? `<p style="margin:0 0 12px;color:#4b5563">${esc(change)}</p>` : '')
        + `<ul style="margin:0 0 16px;padding-left:20px">${apps.map((a) => `<li style="margin:4px 0">${esc(cleanTitle(a.title))}: ${esc(VISITORS_WORDING.appLine(a.visits))}</li>`).join('')}</ul>`
        + `<p style="margin:0 0 20px;color:#4b5563">${esc(VISITORS_WORDING.emailTip)}</p>`
        + `<a href="${esc(openUrl)}" style="display:inline-block;background:#6366f1;color:#fff;padding:12px 24px;border-radius:8px;text-decoration:none;font-weight:600">${esc(VISITORS_WORDING.emailButton)}</a>`
        + `<p style="margin-top:28px;font-size:12px;line-height:1.5;color:#6b7280">${esc(VISITORS_WORDING.footerWhy)}<br>`
        + `<a href="${esc(stopAllUrl)}">${esc(VISITORS_WORDING.footerStopAll)}</a><br>${esc(postalAddress)}</p></div>`;
    return { subject: VISITORS_WORDING.emailSubject(total, headlineApp(apps)), text, html };
}

const isoWeek = (now) => {
    const d = new Date(now); d.setUTCHours(0, 0, 0, 0);
    d.setUTCDate(d.getUTCDate() + 3 - ((d.getUTCDay() + 6) % 7));
    const y = d.getUTCFullYear(); const jan4 = new Date(Date.UTC(y, 0, 4));
    return `${y}-W${String(1 + Math.round(((d - jan4) / DAY - 3 + ((jan4.getUTCDay() + 6) % 7)) / 7)).padStart(2, '0')}`;
};
export const visitorsDedupeKey = (userId, now) => `wv1:${userId}:${isoWeek(now)}`;
export const dayOf = (now) => new Date(now).toISOString().slice(0, 10);

/**
 * Per person: total visits in the last 7 UTC days (today included) and the 7 before, per app, apps with the switch off left out.
 * @param {Array<{project_id, day, visits}>} rows   visit rows from 13 days ago to today
 * @param {Map<string, {id, creator_id, title, suggestions_enabled}>} projects
 */
export function tallyVisits(rows, projects, now) {
    const today = Date.parse(`${dayOf(now)}T00:00:00Z`);
    const out = new Map();
    for (const r of rows) {
        const p = projects.get(r.project_id);
        if (!p || p.suggestions_enabled === false) continue;
        const age = Math.round((today - Date.parse(`${String(r.day).slice(0, 10)}T00:00:00Z`)) / DAY);
        if (age < 0 || age > 13) continue;
        const v = Number(r.visits) || 0;
        if (!out.has(p.creator_id)) out.set(p.creator_id, { total: 0, previous: 0, apps: new Map() });
        const t = out.get(p.creator_id);
        if (age < 7) { t.total += v; const a = t.apps.get(p.id) || { projectId: p.id, title: p.title, visits: 0 }; a.visits += v; t.apps.set(p.id, a); }
        else t.previous += v;
    }
    return out;
}

const bump = (o, k) => { o[k] = (o[k] || 0) + 1; };

/**
 * Who gets a summary now. Pure decisions from `store` (store.mjs: visitRows, visitProjects, users, pushReg, log, projectsCreated).
 * @param {object} a
 * @param {Set<string>} [a.excludeUsers]   people the next-step plan of this same run is notifying (dry run: nothing is written yet)
 */
export async function planVisitors({ store, now, policy = VISITORS_POLICY, isSuppressed = () => false, pushMinVersion, respectWindow = true, alreadyToday = 0, excludeUsers = new Set() }) {
    const since = dayOf(now - 13 * DAY);
    const rows = await store.visitRows({ sinceDay: since });
    const projects = await store.visitProjects([...new Set(rows.map((r) => r.project_id))]);
    const tallies = tallyVisits(rows, projects, now);
    const ids = [...tallies.keys()];
    const [users, regs, log, created] = await Promise.all([
        store.users(ids), store.pushReg(ids), store.log(ids, new Date(now - (policy.capDays + 1) * DAY).toISOString()),
        respectWindow ? store.projectsCreated(ids) : Promise.resolve(new Map()),
    ]);
    const logBy = new Map();
    for (const r of log) { if (!logBy.has(r.user_id)) logBy.set(r.user_id, []); logBy.get(r.user_id).push(r); }
    const reasons = {}; const channels = { push_android: 0, email: 0 }; const decisions = [];
    let budget = Math.max(0, Math.min(policy.perRunLimit, policy.dailyCap - alreadyToday));
    // Most visited first.
    for (const userId of ids.sort((a, b) => tallies.get(b).total - tallies.get(a).total)) {
        const t = tallies.get(userId);
        const apps = [...t.apps.values()].filter((a) => a.visits > 0).sort((a, b) => b.visits - a.visits);
        const skip = (reason, extra = {}) => { bump(reasons, reason); decisions.push({ kind: KIND, userId, projectId: apps[0]?.projectId, decision: 'skip', reason, ...extra }); };
        if (t.total < policy.minVisits || !apps.length) { skip('no_visits'); continue; }
        const u = users.get(userId);
        if (!u) { skip('no_contact'); continue; }
        if (u.suggestion_notifications_enabled === false) { skip('account_off'); continue; }
        // No iPhone push (no iOS work); Android push only from the version named in WEEKLY_VISITORS_PUSH_MIN_VERSION.
        const channel = channelFor({ user: u, hasApns: false, reg: regs.get(userId), pushMinVersion });
        if (!channel) { skip('no_contact'); continue; }
        if (channel === 'email' && (!emailUsable(u.email) || isSuppressed(u.email))) { skip('suppressed', { channel }); continue; }
        const mine = logBy.get(userId) || [];
        if (mine.some((r) => r.kind === KIND && counted(r) && withinDays(r.created_at, policy.capDays, now))) { skip('weekly_cap', { channel }); continue; }
        if (excludeUsers.has(userId) || mine.some((r) => counted(r) && now - Date.parse(r.created_at) < policy.sameDayHours * HOUR)) { skip('same_day', { channel }); continue; }
        if (respectWindow && !insideWindow(now, usualHourUtc(created.get(userId) || []), policy.windowHours)) { skip('outside_window', { channel }); continue; }
        if (budget <= 0) { skip(alreadyToday >= policy.dailyCap ? 'daily_cap' : 'run_limit', { channel }); continue; }
        budget--; bump(channels, channel);
        decisions.push({
            kind: KIND, userId, projectId: apps[0].projectId, decision: 'send', channel: channel === 'email' ? 'email' : 'push', pushKind: channel,
            total: t.total, previous: t.previous, apps: apps.slice(0, policy.maxApps), dedupeKey: visitorsDedupeKey(userId, now),
        });
    }
    return { decisions, users: reasons, channels };
}

/** Sends one planned summary. Same pattern as deliver.mjs: the log row first (pending, unique weekly key), then the send. */
export async function deliverVisitors({ decision, contact, store, senders, events, now, env = process.env, webBase = 'https://vibebuild.cc', apiBase }) {
    const row = { kind: KIND, user_id: decision.userId, project_id: decision.projectId, idea_ids: [], channel: decision.channel, status: 'pending', dedupe_key: decision.dedupeKey, ignored_streak: 0 };
    const ins = await store.insertLog(row);
    if (ins.duplicate) return { status: 'duplicate' };
    if (!ins.id) return { status: 'error', detail: `log write failed (${ins.error})` };
    let outcome = 'failed'; let detail;
    try {
        const open = signToken({ scope: 'open', userId: decision.userId, projectId: decision.projectId, notificationId: ins.id, now, env });
        const all = signToken({ scope: 'all', userId: decision.userId, now, env });
        const api = String(apiBase || env.NEXT_STEPS_API_BASE || 'https://vibecoder-api.fly.dev').replace(/\/+$/, '');
        const openUrl = `${webBase}/project/${decision.projectId}?utm_source=weeklyvisits&utm_medium=email&ns=${open}`;
        const stopAllUrl = `${api}/api/suggestions/unsubscribe?t=${all}`;
        if (decision.pushKind === 'push_android') {
            // A plain notification (kind 'other' opens the project in every app version); English until the app has its own strings.
            const r = await senders.fcm(contact.fcmToken, VISITORS_WORDING.pushTitle(decision.total, headlineApp(decision.apps)), VISITORS_WORDING.pushBody, { kind: 'other', projectId: decision.projectId });
            outcome = r.outcome === 'sent' ? 'sent' : 'failed'; detail = r.outcome;
            if (r.outcome === 'unregistered') await store.clearFcmToken(decision.userId, contact.fcmToken);
        } else {
            const mail = buildVisitorsEmail({ total: decision.total, previous: decision.previous, apps: decision.apps, openUrl, stopAllUrl, postalAddress: String(env.NEXT_STEPS_POSTAL_ADDRESS || '').trim() || POSTAL_ADDRESS });
            const r = await senders.email({ to: contact.email, subject: mail.subject, text: mail.text, html: mail.html, headers: { 'List-Unsubscribe': `<${stopAllUrl}>`, 'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click' } });
            outcome = r.ok ? 'sent' : 'failed'; detail = r.ok ? undefined : `email ${r.status || 'error'}`;
        }
    } catch (e) { outcome = 'failed'; detail = e?.code || e?.name || 'error'; }
    await store.updateLog(ins.id, outcome === 'sent' ? { status: 'sent', sent_at: new Date(now).toISOString() } : { status: 'failed' });
    if (outcome === 'sent') await events?.record('weekly_visitors_notification_sent', { userId: decision.userId, props: { channel: decision.channel, visits: decision.total } });
    return { status: outcome, detail };
}

/** Closed gates for sending summaries (the shared ones are checked by the caller). Empty when open. */
export function visitorsGates({ env, schema, sentToday, dailyCap = VISITORS_POLICY.dailyCap, wording = visitorsWordingHash(), now = Date.now() }) {
    const g = [];
    const win = sendWindow(env.WEEKLY_VISITORS_ENABLED, now);
    if (!win.allowed) g.push(win.startsAt ? `WEEKLY_VISITORS_ENABLED starts sending at ${new Date(win.startsAt).toISOString()}` : 'WEEKLY_VISITORS_ENABLED is not "true" or a start time');
    if (env.WEEKLY_VISITORS_WORDING_OK !== wording) g.push('WEEKLY_VISITORS_WORDING_OK does not match the summary wording fingerprint (the owner has not approved this text)');
    if (schema && !schema.kindColumn) g.push('the migration 20261217000000 (notification kind) is not applied');
    if (sentToday >= dailyCap) g.push(`the summary daily cap (${dailyCap}) is already used today`);
    return g;
}
