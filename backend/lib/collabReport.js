// How to tell whether "behave like a collaborator" worked, as numbers before and after it. Pure: rows in, counts out. Nothing here
// returns an id, a name, an address or any words a person wrote.
//
// "Before" is [from, cutover), "after" is [cutover, asOf). A person counts only if they are an outside creator (see isOutside).
import { isFixRequest } from './fixRequest.js';

const HOUR = 60 * 60 * 1000;
export const DAY = 24 * HOUR;

/** Our own and test accounts, and the store's automated reviewers; the same pattern as docs/analytics.md. */
export const NOT_OUTSIDE = /(sushanth|puzzleverse|kreativekoala|supravoice|sendsmiles|calldesk\.tech|example\.com|vbtest|(^|[^a-z])test([^a-z]|$)|\.[0-9]{5}@gmail|cloudtestlabaccounts)/i;

/** A predicate for user ids. Telegram people may have no account row; any other id without a row (a removed test account) is left out. */
export function outsideCreators(users) {
    const rows = new Map((users || []).map((u) => [u.user_id, u]));
    return (id) => {
        if (typeof id !== 'string' || !id) return false;
        const row = rows.get(id);
        if (!row) return id.startsWith('tg_');
        return !NOT_OUTSIDE.test(row.email || '');
    };
}

const at = (v) => Date.parse(v);
const within = (t, from, to) => t >= from && t < to;
const share = (n, of) => (of ? Math.round((n / of) * 1000) / 10 : null); // per cent, one decimal; null when there is nothing to divide
const isPreviewName = (sub) => /^(prev|preview)-/.test(sub || '');
const isFork = (p) => Boolean(p.parent_project_id || p.forked_from);

/** Each outside creator's very first app that was built (not a remix, not failed). */
export function firstBuilds(projects, isOutside) {
    const first = new Map();
    for (const p of projects || []) {
        if (!isOutside(p.creator_id) || isFork(p) || !(p.status === null || p.status === undefined || p.status === 'ready')) continue;
        const t = at(p.created_at);
        const have = first.get(p.creator_id);
        if (!have || t < have.t) first.set(p.creator_id, { id: p.id, userId: p.creator_id, t });
    }
    return [...first.values()];
}

/** Share of first builds followed by an edit of that app, or a publish, within `windowMs`. Only builds whose window has fully passed. */
export function firstBuildFollowUp({ first, usage, deployments, events }, { from, to, windowMs }) {
    const done = first.filter((b) => within(b.t, from, to) && b.t + windowMs <= to);
    let edited = 0; let published = 0; let either = 0;
    for (const b of done) {
        const soon = (v) => { const t = at(v); return t > b.t && t <= b.t + windowMs; };
        const e = (usage || []).some((u) => u.action_type === 'tweak' && u.project_id === b.id && soon(u.created_at));
        const p = (events || []).some((x) => x.event === 'publish' && x.user_id === b.userId && soon(x.created_at))
            || (deployments || []).some((d) => d.project_id === b.id && !isPreviewName(d.subdomain) && soon(d.deployed_at));
        if (e) edited++; if (p) published++; if (e || p) either++;
    }
    return { first_builds: done.length, edited, published, edited_or_published: either, edited_or_published_pct: share(either, done.length) };
}

function eventsIn({ events, isOutside }, from, to) {
    return (events || []).filter((e) => isOutside(e.user_id) && within(at(e.created_at), from, to));
}
const named = (list, ...names) => list.filter((e) => names.includes(e.event));
const followedBy = (all, e, names, windowMs, test = () => true) => all.some((x) => x.user_id === e.user_id && names.includes(x.event) && at(x.created_at) > at(e.created_at) && at(x.created_at) <= at(e.created_at) + windowMs && test(x));

/** Builds that came back as a question, and what became of them. */
export function questions(data, { from, to }) {
    const list = eventsIn(data, from, to);
    const shown = named(list, 'question_shown').length;
    const chosen = named(list, 'question_option_chosen').length;
    const typed = named(list, 'question_free_text').length;
    const abandoned = named(list, 'question_abandoned').length;
    const newBuilds = named(list, 'build_started').filter((e) => e.props?.build_kind === 'new').length;
    return { new_builds: newBuilds, asked: shown, asked_pct_of_new_builds: share(shown, newBuilds), option_chosen: chosen, own_words: typed, abandoned_after_a_day: abandoned, abandoned_pct_of_asked: share(abandoned, shown) };
}

/** Messages answered in words instead of built or changed. */
export function answers(data, { from, to }) {
    const all = (data.events || []).filter((e) => data.isOutside(e.user_id));
    const list = eventsIn(data, from, to);
    const shown = named(list, 'answer_shown');
    const onNew = shown.filter((e) => e.props?.build_kind !== 'tweak');
    const onChange = shown.length - onNew.length;
    const messages = named(list, 'build_started').filter((e) => e.props?.build_kind === 'new').length + named(list, 'tweak_started').length;
    const thenBuilt = onNew.filter((e) => followedBy(all, e, ['build_ready'], DAY)).length;
    return { messages: messages, answered: shown.length, answered_pct_of_messages: share(shown.length, messages), answered_new: onNew.length, answered_change: onChange, answered_new_then_built_within_a_day: thenBuilt };
}

/** Notes sent with a finished build or change, and whether the person acted within a day. */
export function notes(data, { from, to }) {
    const all = (data.events || []).filter((e) => data.isOutside(e.user_id));
    const sent = named(eventsIn(data, from, to), 'notes_sent');
    const changed = sent.filter((e) => followedBy(all, e, ['tweak_started'], DAY)).length;
    const published = sent.filter((e) => followedBy(all, e, ['publish'], DAY)).length;
    const either = sent.filter((e) => followedBy(all, e, ['tweak_started', 'publish'], DAY)).length;
    return { notes_sent: sent.length, for_changes: sent.filter((e) => e.props?.build_kind === 'tweak').length, nothing_changed: sent.filter((e) => e.props?.unchanged === true).length, then_changed_within_a_day: changed, then_published_within_a_day: published, then_either_pct: share(either, sent.length) };
}

/** Changes the server accepted that read as repairs (recorded from the release that added props.fix_request). */
export function fixFromEvents(data, { from, to }) {
    const list = named(eventsIn(data, from, to), 'tweak_submitted').filter((e) => typeof e.props?.fix_request === 'boolean');
    const fix = list.filter((e) => e.props.fix_request).length;
    return { changes_requested: list.length, fix_requests: fix, fix_pct: share(fix, list.length) };
}

/**
 * The same measure from version history, which reaches back before the events: `history` is [{ projectId, creatorId, date, text }],
 * one row per applied change. The text is looked at here and goes no further.
 */
export function fixFromHistory(history, isOutside, { from, to }) {
    const list = (history || []).filter((h) => isOutside(h.creatorId) && within(at(h.date), from, to));
    const fixes = list.filter((h) => isFixRequest(h.text));
    const edited = new Set(list.map((h) => h.projectId)).size;
    return { changes_applied: list.length, fix_changes: fixes.length, fix_pct: share(fixes.length, list.length), projects_changed: edited, projects_with_a_fix: new Set(fixes.map((h) => h.projectId)).size, fix_changes_per_changed_project: edited ? Math.round((fixes.length / edited) * 100) / 100 : null };
}

export function context(data, { from, to }) {
    const list = eventsIn(data, from, to);
    return {
        days: Math.round(((to - from) / DAY) * 10) / 10,
        people_building_or_changing: new Set(named(list, 'build_started', 'tweak_started').map((e) => e.user_id)).size,
        new_builds: named(list, 'build_started').filter((e) => e.props?.build_kind === 'new').length,
        changes: named(list, 'tweak_started').length,
        publishes: named(list, 'publish').length,
        thumbs_up: (data.feedback || []).filter((f) => data.isOutside(f.user_id) && f.rating === 'up' && within(at(f.created_at), from, to)).length,
        thumbs_down: (data.feedback || []).filter((f) => data.isOutside(f.user_id) && f.rating === 'down' && within(at(f.created_at), from, to)).length,
    };
}

/** Everything, for both periods. `history` may be null (version history was not read). */
export function collaboratorReport(raw, { from, cutover, asOf, history = null }) {
    const isOutside = outsideCreators(raw.users);
    const data = { ...raw, isOutside };
    const first = firstBuilds(raw.projects, isOutside);
    const period = (a, b) => ({
        context: context(data, { from: a, to: b }),
        first_build_followed_up_24h: firstBuildFollowUp({ first, ...raw }, { from: a, to: b, windowMs: DAY }),
        first_build_followed_up_7d: firstBuildFollowUp({ first, ...raw }, { from: a, to: b, windowMs: 7 * DAY }),
        questions: questions(data, { from: a, to: b }),
        answers_without_build: answers(data, { from: a, to: b }),
        notes: notes(data, { from: a, to: b }),
        fix_requests_recorded: fixFromEvents(data, { from: a, to: b }),
        ...(history && { fix_changes_from_history: fixFromHistory(history, isOutside, { from: a, to: b }) }),
    });
    return { from: new Date(from).toISOString(), cutover: new Date(cutover).toISOString(), as_of: new Date(asOf).toISOString(), before: period(from, cutover), after: period(cutover, asOf) };
}
