import '../helpers/env.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import {
    autopilotConfig, allowedFor, weekOf, beforeWindow, afterWindow, measurable, verdictFor, changePercent, checkProposal, parseProposal, costOf,
    userMessage, createAutopilot, createLoopbackChanges, publicProposal, startAutopilotSweep, usesAuth, langName,
} from '../../lib/autopilot.js';
import { createAutopilotRouter, createAutopilotAdminRouter } from '../../routes/autopilot.routes.js';
import { checkInternalAuth, _resetInternalAuth } from '../../lib/internalAuth.js';
import { listen } from '../helpers/http.mjs';
import { zip, file } from '../helpers/zip.mjs';

const OWNER = '82415a1a-097e-4290-9fbf-0e4a959b6d05';
const OTHER = '00000000-0000-4000-8000-0000000000aa';
const PID = '11111111-1111-4111-8111-111111111111';
const SHA0 = 'a'.repeat(40); const SHA1 = 'b'.repeat(40); const SHA2 = 'c'.repeat(40);
const BUNDLE = zip([file('index.html', '<html><body><h1>Plant watering log</h1><button id="add">Add plant</button><script src="app.js"></script></body></html>'), file('app.js', 'const plants = [];')]);
const AUTH_BUNDLE = zip([file('index.html', '<html><body><script>vibe.auth.signIn()</script></body></html>')]);
const ENV = { AUTOPILOT_ENABLED: 'allowlist', AUTOPILOT_ALLOWLIST: `${OWNER}, not-an-id` };
const T0 = Date.parse('2026-12-21T09:00:00Z'); // a Monday
const DAY = 86_400_000;
const GOOD = { change: 'Make the first screen say in one line what the app does and put the Add plant button right under it.', change_en: 'Make the first screen say in one line what the app does and put the Add plant button right under it.', reason: 'Most visitors leave in seconds: a clear first line and one obvious button should keep more of them.', risk: 'layout' };

function memStore({ project = {}, metrics = () => ({ visitors: 5, returning: 1, signups: 0 }) } = {}) {
    const st = {
        project: { id: PID, creator_id: OWNER, title: 'Plants', initial_prompt: 'a plant watering log', bundle: BUNDLE, published_url: 'https://plants.vibebuild.cc', published_commit: SHA0, ...project },
        settings: new Map(), proposals: [], metricCalls: [],
    };
    let n = 0;
    const api = {
        st,
        async project(id) { return id === st.project.id ? { ...st.project } : null; },
        async setting(pid) { return st.settings.get(pid) || null; },
        async saveSetting(row) { st.settings.set(row.project_id, { ...row }); return { ...row }; },
        async enabledSettings() { return [...st.settings.values()].filter((s) => s.enabled); },
        async proposals(pid, limit = 10) { return st.proposals.filter((p) => p.project_id === pid).sort((a, b) => b.created_at.localeCompare(a.created_at)).slice(0, limit).map((p) => ({ ...p })); },
        async proposal(id) { const p = st.proposals.find((x) => x.id === id); return p ? { ...p } : null; },
        async insertProposal(row) {
            if (st.proposals.some((p) => p.project_id === row.project_id && ((p.week === row.week && p.error_code !== 'dropped_false_positive') || (['proposed', 'making', 'made'].includes(p.status) && ['proposed', 'making', 'made'].includes(row.status))))) return { duplicate: true };
            const r = { id: `00000000-0000-4000-8000-${String(++n).padStart(12, '0')}`, created_at: new Date(api.now()).toISOString(), manual_change: false, ...row };
            st.proposals.push(r); return { row: { ...r } };
        },
        async moveProposal(id, from, patch) { const p = st.proposals.find((x) => x.id === id); if (!p || !from.includes(p.status)) return null; Object.assign(p, patch); return { ...p }; },
        async byStatus(statuses) { return st.proposals.filter((p) => statuses.includes(p.status)).map((p) => ({ ...p })); },
        async recent() { return [...st.proposals].reverse().map((p) => ({ ...p })); },
        async metric(pid, from, to) { st.metricCalls.push([from, to]); return metrics(from, to); },
        async creditRows() { return []; },
        now: () => T0,
    };
    return api;
}

function fakeModel(reply = GOOD, { status = 200 } = {}) {
    const calls = [];
    const fetchImpl = async (url, init) => {
        calls.push({ url, body: JSON.parse(init.body), headers: init.headers });
        if (status !== 200) return { ok: false, status, json: async () => ({}) };
        return { ok: true, status: 200, json: async () => ({ model: 'claude-haiku-4-5-20251001', usage: { input_tokens: 4200, output_tokens: 260 }, content: [{ type: 'text', text: typeof reply === 'string' ? reply : JSON.stringify(reply) }] }) };
    };
    return { calls, fetchImpl };
}

function fakeChanges({ tweak = { ok: true, commitSha: SHA1 }, versions = [{ sha: SHA1 }, { sha: SHA0 }], revert = { ok: true } } = {}) {
    const calls = [];
    return {
        calls,
        async tweak(a) { calls.push(['tweak', a]); return tweak; },
        async versions(a) { calls.push(['versions', a]); return versions; },
        async revert(a) { calls.push(['revert', a]); return revert; },
    };
}

function setup(o = {}) {
    let clock = o.now ?? T0;
    const store = memStore(o);
    store.now = () => clock;
    const model = fakeModel(o.reply, o.model);
    const changes = fakeChanges(o.changes);
    const booked = []; const events = []; const llm = [];
    const costGuard = { book: async (kind, opts) => { booked.push([kind, opts]); return o.budget === false ? { ok: false } : { ok: true, release: async () => booked.push(['release', kind]) }; } };
    const ap = createAutopilot({ store, costGuard, changes, fetchImpl: model.fetchImpl, getApiKey: () => 'fake-key-for-tests', env: { ...ENV, ...(o.env || {}) }, now: () => clock, log: () => {},
        recordLlm: (r) => llm.push(r), events: { emit: (name, e) => events.push([name, e.props]) }, isPro: o.isPro || (async () => false) });
    return { ap, store, model, changes, booked, events, llm, tick: (ms) => { clock += ms; }, setNow: (t) => { clock = t; } };
}

// --------------------------------------------------------------------------------------------------- switches and dates

test('AUTOPILOT_ENABLED: off by default, allowlist only lists valid ids, true is everyone; the Pro gate is a separate switch, off by default', () => {
    assert.equal(autopilotConfig({}).mode, 'off');
    assert.equal(autopilotConfig({ AUTOPILOT_ENABLED: 'off' }).mode, 'off');
    const c = autopilotConfig(ENV);
    assert.equal(c.mode, 'allowlist');
    assert.deepEqual([...c.allowlist], [OWNER]);
    assert.equal(allowedFor(OWNER, c), true);
    assert.equal(allowedFor(OTHER, c), false);
    assert.equal(allowedFor(OTHER, autopilotConfig({ AUTOPILOT_ENABLED: 'true' })), true);
    assert.equal(allowedFor(OWNER, autopilotConfig({})), false);
    assert.equal(c.proGate, false);
    assert.equal(autopilotConfig({ AUTOPILOT_PRO_GATE: 'true' }).proGate, true);
});

test('weeks start on Monday (UTC); the before window is the 7 days before, the after window the 7 days after the change day', () => {
    assert.equal(weekOf(Date.parse('2026-12-21T00:00:00Z')), '2026-12-21');
    assert.equal(weekOf(Date.parse('2026-12-27T23:59:00Z')), '2026-12-21');
    assert.equal(weekOf(Date.parse('2026-12-17T10:00:00Z')), '2026-12-14');
    assert.deepEqual(beforeWindow(T0), { from: '2026-12-14', to: '2026-12-20' });
    assert.deepEqual(afterWindow(T0), { from: '2026-12-22', to: '2026-12-28' });
    assert.equal(measurable(T0, Date.parse('2026-12-28T23:00:00Z')), false);
    assert.equal(measurable(T0, Date.parse('2026-12-29T00:30:00Z')), true);
});

test('an effect is claimed only at 20+ visitors in BOTH weeks; 20 to 49 is an early sign; 50+ is shown plainly', () => {
    assert.equal(verdictFor(0, 0), 'too_few');
    assert.equal(verdictFor(19, 300), 'too_few');
    assert.equal(verdictFor(300, 19), 'too_few');
    assert.equal(verdictFor(20, 49), 'early');
    assert.equal(verdictFor(50, 50), 'clear');
    assert.equal(changePercent(20, 30), 50);
    assert.equal(changePercent(0, 5), null);
});

// --------------------------------------------------------------------------------------------------- hard rules

test('the rules in code drop payments, sign-in changes, removals, connectors, outside links, data deletion, schema and messages: in English or via the English copy', () => {
    const p = (en, text = en, risk = 'feature') => checkProposal({ change_text: text, change_en: en, reason: 'A reason that is long enough.', risk });
    assert.deepEqual(p('Add a Stripe checkout for a premium plan'), { ok: false, rule: 'payments' });
    assert.deepEqual(p('Require a log in before people can see the list'), { ok: false, rule: 'sign_in' });
    assert.deepEqual(p('Change the sign in method to a magic link'), { ok: false, rule: 'sign_in' });
    assert.deepEqual(p('Remove the settings page to keep it simple'), { ok: false, rule: 'removes_feature' });
    assert.deepEqual(p('Fetch data from a weather API to show the forecast'), { ok: false, rule: 'connector' });
    assert.deepEqual(p('Add a button that opens https://example.com'), { ok: false, rule: 'external_link' });
    assert.deepEqual(p('Add Google Analytics to the page'), { ok: false, rule: 'external_link' });
    assert.deepEqual(p('Clear all data when the page loads'), { ok: false, rule: 'data_deletion' });
    assert.deepEqual(p('Add a new column to the database for likes'), { ok: false, rule: 'schema' });
    assert.deepEqual(p('Send an email to visitors every week'), { ok: false, rule: 'messages' });
    // the first real proposal (2026-12-17) was a "live visitor counter": made-up social proof is dropped
    assert.deepEqual(p('Add a prominent live visitor counter in the top-right corner of the header showing real-time active users on the site'), { ok: false, rule: 'fake_claims' });
    assert.deepEqual(p('Add three customer testimonials under the headline'), { ok: false, rule: 'fake_claims' });
    assert.deepEqual(p('Show "Trusted by 10,000+ users" under the button'), { ok: false, rule: 'fake_claims' });
    assert.deepEqual(p('Add a countdown timer saying the offer ends soon'), { ok: false, rule: 'fake_claims' });
    // invented reviews, ratings and quoted praise are still dropped
    for (const t of ['Add a row of 5-star reviews under the headline', 'Show what customer reviews say about the app', 'Add a badge saying the app is rated 4.9 by users',
        'Show a 4.8/5 score next to the title', 'Add a "What our users say" section', 'Add a quote "This changed my mornings" - Sarah under the button',
        'Add a five star rating badge to the header', 'Show glowing reviews from happy customers', 'Add a section with sample user ratings']) {
        assert.deepEqual(p(t), { ok: false, rule: 'fake_claims' }, t);
    }
    // "review" / "rating" as a plain product noun is fine (2026-12-28: a security-review app's share button was dropped)
    for (const t of ["Add a prominent 'Share this review' button below the main action buttons that lets visitors copy a link or message to send to friends, so they can try the security review themselves.",
        'Add a code review checklist the user can tick off', 'Add a button to review your answers before submitting the quiz',
        'Show a summary of the review results at the top', 'Let people rate each recipe from 1 to 5 with a tap']) {
        assert.equal(p(t, undefined, 'feature').ok, true, t);
    }
    // another language: the English copy carries the check
    assert.deepEqual(p('Remove the history list', 'Elimina la lista del historial'), { ok: false, rule: 'removes_feature' });
    assert.deepEqual(checkProposal({ change_text: 'Elimina la lista del historial', reason: 'Una razón suficientemente larga.', risk: 'copy' }), { ok: false, rule: 'no_english' });
    assert.equal(checkProposal({ ...parseProposal(JSON.stringify(GOOD)) }).ok, true);
    assert.equal(p('Arrange the cards in two columns on wide screens and make the share button bigger', undefined, 'layout').ok, true, 'layout columns and a share button are fine');
    assert.equal(p('Make the sign up button bigger and say what you get by signing up', undefined, 'copy').ok, true, 'wording around sign-up is not a sign-in change');
    assert.deepEqual(checkProposal({ ...parseProposal(JSON.stringify(GOOD)), risk: 'big' }), { ok: false, rule: 'risk' });
});

test('parseProposal reads the JSON object out of a reply and cleans it; junk gives null', () => {
    assert.equal(parseProposal('no json here'), null);
    assert.equal(parseProposal('{"change": ""}'), null);
    const p = parseProposal(`Sure!\n${JSON.stringify({ ...GOOD, risk: 'LAYOUT' })}\n`);
    assert.equal(p.risk, 'layout');
    assert.equal(p.change_text, GOOD.change);
});

test('the prompt carries the goal, both weeks, the code as data and every earlier idea so none is repeated; the language is named', () => {
    const m = userMessage({ goal: 'returning', request: 'plants', code: '<html>', lang: 'es', weeks: { last: 3, previous: 1 }, history: [{ change_en: 'Add a streak', status: 'reverted', verdict: 'too_few', before: 2, after: 1 }] });
    assert.match(m, /returning visitors/);
    assert.match(m, /last 7 days: 3; the 7 days before: 1/);
    assert.match(m, /"Add a streak" -> reverted \(too_few: 2 before, 1 after\)/);
    assert.match(m, /in Spanish/);
    assert.match(m, /invents facts/);
    assert.equal(langName('pt-BR'), 'Portuguese');
    assert.match(langName(''), /same language/);
});

test('cost per proposal from the reply usage at claude-haiku-4-5 prices', () => {
    assert.equal(costOf({ input_tokens: 4200, output_tokens: 260 }), 0.0055);
    assert.equal(costOf({}), 0);
});

// --------------------------------------------------------------------------------------------------- proposing

test('switching on needs a published app; it saves the goal and language and asks for the first proposal at once', async () => {
    const s = setup();
    await s.ap.configure(PID, OWNER, { enabled: true, goal: 'visitors', lang: 'es' });
    await new Promise((r) => setImmediate(r)); await new Promise((r) => setTimeout(r, 5));
    assert.equal(s.store.st.settings.get(PID).lang, 'es');
    assert.equal(s.store.st.proposals.length, 1);
    assert.equal(s.store.st.proposals[0].status, 'proposed');
    assert.deepEqual(s.booked[0], ['autopilot', { established: true }]);
    assert.equal(s.model.calls.length, 1);
    assert.equal(s.model.calls[0].body.model, 'claude-haiku-4-5-20251001');
    assert.equal(s.store.st.proposals[0].cost_usd, 0.0055);
    assert.ok(s.events.some(([n]) => n === 'autopilot_on'));

    const u = setup({ project: { published_url: null } });
    await assert.rejects(u.ap.configure(PID, OWNER, { enabled: true }), { code: 'not_published' });
});

test('not on the allowlist / not the owner / sign-ups without sign-in / Pro gate on', async () => {
    const s = setup();
    assert.deepEqual(await s.ap.status(PID, OTHER), { available: false });
    await assert.rejects(s.ap.configure(PID, OTHER, { enabled: true }), { code: 'not_available' });
    const all = setup({ env: { AUTOPILOT_ENABLED: 'true' } });
    await assert.rejects(all.ap.configure(PID, OTHER, { enabled: true }), { code: 'forbidden' });
    await assert.rejects(s.ap.configure(PID, OWNER, { enabled: true, goal: 'signups' }), { code: 'no_sign_in' });
    assert.deepEqual((await s.ap.status(PID, OWNER)).goals, ['visitors', 'returning']);
    const a = setup({ project: { bundle: AUTH_BUNDLE } });
    assert.deepEqual((await a.ap.status(PID, OWNER)).goals, ['visitors', 'signups', 'returning']);
    // Pro gate on: every account has monthly credits (autopilotGate.test.mjs covers running out), so a fresh account may switch on.
    const pro = setup({ env: { AUTOPILOT_PRO_GATE: 'true' } });
    await pro.ap.configure(PID, OWNER, { enabled: true });
    assert.equal((await pro.ap.status(PID, OWNER)).needs_pro, false);
    assert.equal((await pro.ap.status(PID, OWNER)).credits.grant, 20);
    const paid = setup({ env: { AUTOPILOT_PRO_GATE: 'true' }, isPro: async () => true });
    await paid.ap.configure(PID, OWNER, { enabled: true });
    assert.equal((await setup().ap.status(PID, OWNER)).needs_pro, false, 'gate off: nobody needs Pro');
    assert.equal(usesAuth('vibe.auth.signIn()'), true);
});

test('an app with no visitors in 14 days gets no proposal and no model call; the budget refusing means no call either', async () => {
    const s = setup({ metrics: () => ({ visitors: 0, returning: 0, signups: 0 }) });
    await s.store.saveSetting({ project_id: PID, user_id: OWNER, enabled: true, goal: 'visitors' });
    assert.deepEqual(await s.ap.propose(PID), { skipped: 'no_traffic' });
    assert.equal(s.model.calls.length, 0);
    assert.ok((await s.ap.propose(PID, { force: true })).made, 'the owner can force one (first real cycle)');
    const b = setup({ budget: false });
    await b.store.saveSetting({ project_id: PID, user_id: OWNER, enabled: true, goal: 'visitors' });
    assert.deepEqual(await b.ap.propose(PID), { skipped: 'budget' });
    assert.equal(b.model.calls.length, 0);
});

test('first idea: switching on an app with 0 visitors makes its first idea at once (awaited); later switch-ons keep the visitor rule', async () => {
    const s = setup({ metrics: () => ({ visitors: 0, returning: 0, signups: 0 }), env: { AUTOPILOT_PRO_GATE: 'true' } });
    await s.ap.configure(PID, OWNER, { enabled: true, goal: 'visitors' });
    assert.equal(s.store.st.proposals.length, 1, 'made before configure returned');
    assert.equal(s.store.st.proposals[0].status, 'proposed');
    assert.equal(s.model.calls.length, 1);
    const st = await s.ap.status(PID, OWNER);
    assert.equal(st.current.status, 'proposed');
    // Off and on again in a later week, still no visitors: not the first idea any more, so the visitor rule applies.
    await s.store.moveProposal(s.store.st.proposals[0].id, ['proposed'], { status: 'skipped' });
    await s.ap.configure(PID, OWNER, { enabled: false });
    s.tick(7 * DAY);
    await s.ap.configure(PID, OWNER, { enabled: true });
    await new Promise((r) => setImmediate(r)); await new Promise((r) => setTimeout(r, 5));
    assert.equal(s.store.st.proposals.length, 1);
    assert.equal(s.model.calls.length, 1);
    // A failing first call does not fail the switch.
    const f = setup({ metrics: () => ({ visitors: 0, returning: 0, signups: 0 }), model: { status: 529 } });
    const saved = await f.ap.configure(PID, OWNER, { enabled: true });
    assert.equal(saved.enabled, true);
    assert.equal(f.store.st.proposals.length, 0);
});

test('one proposal per app per week, never two open at once; a model failure gives the booking back', async () => {
    const s = setup();
    await s.store.saveSetting({ project_id: PID, user_id: OWNER, enabled: true, goal: 'visitors' });
    assert.ok((await s.ap.propose(PID)).made);
    assert.deepEqual(await s.ap.propose(PID), { skipped: 'open' });
    await s.store.moveProposal(s.store.st.proposals[0].id, ['proposed'], { status: 'skipped' });
    assert.deepEqual(await s.ap.propose(PID), { skipped: 'this_week' });
    s.tick(7 * DAY);
    assert.ok((await s.ap.propose(PID)).made, 'next week: a new one');
    assert.equal(s.model.calls.length, 2);
    assert.match(s.model.calls[1].body.messages[0].content, /-> skipped/, 'the skipped idea is in the history');

    const f = setup({ model: { status: 529 } });
    await f.store.saveSetting({ project_id: PID, user_id: OWNER, enabled: true, goal: 'visitors' });
    assert.deepEqual(await f.ap.propose(PID), { skipped: 'model_529' });
    assert.deepEqual(f.booked.at(-1), ['release', 'autopilot']);
    assert.equal(f.store.st.proposals.length, 0);
});

test('a proposal that breaks a rule is dropped for the week, kept in the log, and never retried with a second paid call', async () => {
    const s = setup({ reply: { ...GOOD, change_en: 'Add a Stripe checkout so people can buy the premium plan' } });
    await s.store.saveSetting({ project_id: PID, user_id: OWNER, enabled: true, goal: 'visitors' });
    const r = await s.ap.propose(PID);
    assert.equal(r.skipped, 'rule:payments');
    assert.equal(s.store.st.proposals[0].status, 'dropped');
    assert.deepEqual(await s.ap.propose(PID), { skipped: 'this_week' });
    assert.equal(s.model.calls.length, 1);
    assert.equal((await s.ap.status(PID, OWNER)).history.length, 0, 'dropped proposals are not shown to the creator');
    const log = await s.ap.adminLog();
    assert.equal(log.log[0].error_code, 'rule:payments');
});

test('a dropped idea relabelled dropped_false_positive no longer holds the week; any other dropped row still does', async () => {
    const s = setup();
    await s.store.saveSetting({ project_id: PID, user_id: OWNER, enabled: true, goal: 'visitors' });
    assert.ok((await s.ap.propose(PID)).made);
    const row = s.store.st.proposals[0];
    Object.assign(row, { status: 'dropped', error_code: 'rule:fake_claims' });
    assert.deepEqual(await s.ap.propose(PID, { force: true }), { skipped: 'this_week' }, 'a plain dropped row holds the week');
    row.error_code = 'dropped_false_positive';
    const again = await s.ap.propose(PID, { force: true });
    assert.ok(again.made, 'the relabelled row does not block a new idea the same week');
    assert.equal(s.store.st.proposals.length, 2);
    assert.equal(s.store.st.proposals[1].week, row.week);
    assert.equal(s.model.calls.length, 2);
    assert.deepEqual(await s.ap.propose(PID), { skipped: 'open' });
});

// --------------------------------------------------------------------------------------------------- approve, skip, undo, measure

async function proposed(o) {
    const s = setup(o);
    await s.store.saveSetting({ project_id: PID, user_id: OWNER, enabled: true, goal: 'visitors' });
    const r = await s.ap.propose(PID);
    return { ...s, p: r.made };
}

test('approve stores the before window, makes the change through the change route as the creator, and records both versions', async () => {
    const s = await proposed({ metrics: (from) => (from === '2026-12-14' ? { visitors: 24, returning: 3 } : { visitors: 5 }) });
    const done = await s.ap.approve(PID, s.p.id, OWNER, { wait: true });
    assert.equal(done.status, 'made');
    assert.equal(done.sha_after, SHA1);
    assert.equal(done.sha_before, SHA0);
    assert.deepEqual([done.before_from, done.before_to, done.before_value, done.before_visitors], ['2026-12-14', '2026-12-20', 24, 24]);
    assert.deepEqual(s.changes.calls[0], ['tweak', { projectId: PID, userId: OWNER, text: GOOD.change }]);
    await assert.rejects(s.ap.approve(PID, s.p.id, OWNER), { code: 'not_open' });
    const pub = publicProposal(done, T0);
    assert.equal(pub.can_undo, true);
    assert.equal(pub.measure_on, '2026-12-29');
    assert.equal(pub.change_en, undefined, 'the English copy and accounting are not sent to clients');
    assert.equal(pub.cost_usd, undefined);
});

test('approve: not the owner -> not found; a failed change is recorded and nothing else happens; an old proposal expires', async () => {
    const s = await proposed({ changes: { tweak: { ok: false, code: 'nothing_changed' } } });
    await assert.rejects(s.ap.approve(PID, s.p.id, OTHER), { code: 'not_available' });
    const done = await s.ap.approve(PID, s.p.id, OWNER, { wait: true });
    assert.equal(done.status, 'failed');
    assert.equal(done.error_code, 'nothing_changed');
    const e = await proposed();
    e.tick(8 * DAY);
    await assert.rejects(e.ap.approve(PID, e.p.id, OWNER), { code: 'expired' });
});

test('skip closes the proposal; it cannot then be approved', async () => {
    const s = await proposed();
    assert.equal((await s.ap.skip(PID, s.p.id, OWNER)).status, 'skipped');
    await assert.rejects(s.ap.approve(PID, s.p.id, OWNER), { code: 'not_open' });
});

test('undo reverts to the version before; with later changes it asks for confirmation first', async () => {
    const s = await proposed();
    await s.ap.approve(PID, s.p.id, OWNER, { wait: true });
    s.store.st.project.published_commit = SHA1;
    const r = await s.ap.undo(PID, s.p.id, OWNER);
    assert.equal(r.status, 'reverted');
    assert.deepEqual(s.changes.calls.at(-1), ['revert', { projectId: PID, userId: OWNER, sha: SHA0 }]);
    await assert.rejects(s.ap.undo(PID, s.p.id, OWNER), { code: 'cannot_undo' });

    const l = await proposed();
    await l.ap.approve(PID, l.p.id, OWNER, { wait: true });
    l.store.st.project.published_commit = SHA2; // the creator changed the app afterwards
    await assert.rejects(l.ap.undo(PID, l.p.id, OWNER), (e) => e.code === 'later_changes' && e.laterChanges === true);
    assert.equal((await l.ap.undo(PID, l.p.id, OWNER, { confirm: true })).status, 'reverted');

    const x = await proposed({ changes: { revert: { ok: false, code: 'http_500' } } });
    await x.ap.approve(PID, x.p.id, OWNER, { wait: true });
    x.store.st.project.published_commit = SHA1;
    await assert.rejects(x.ap.undo(PID, x.p.id, OWNER), { code: 'revert_failed' });
    assert.equal(x.store.st.proposals[0].status, 'made');
});

test('measure: after the 7 days after, both numbers are stored with the honest label, and a manual change is flagged', async () => {
    const s = await proposed({ metrics: (from) => (from === '2026-12-14' ? { visitors: 30 } : from === '2026-12-22' ? { visitors: 45 } : { visitors: 5 }) });
    await s.ap.approve(PID, s.p.id, OWNER, { wait: true });
    s.store.st.project.published_commit = SHA1;
    assert.equal(await s.ap.measure(s.store.st.proposals[0]), null, 'not before the week is over');
    s.setNow(Date.parse('2026-12-29T01:00:00Z'));
    const m = await s.ap.measure({ ...s.store.st.proposals[0] });
    assert.deepEqual([m.status, m.after_from, m.after_to, m.after_value, m.verdict, m.manual_change], ['measured', '2026-12-22', '2026-12-28', 45, 'early', false]);
    assert.equal(publicProposal(m, Date.parse('2026-12-29T01:00:00Z')).change_percent, 50);

    const few = await proposed();
    await few.ap.approve(PID, few.p.id, OWNER, { wait: true });
    few.store.st.project.published_commit = SHA2;
    few.setNow(Date.parse('2026-12-30T01:00:00Z'));
    const fm = await few.ap.measure({ ...few.store.st.proposals[0] });
    assert.equal(fm.verdict, 'too_few');
    assert.equal(fm.manual_change, true);
    assert.equal(publicProposal(fm).change_percent, null, 'no percentage is ever shown with too few visitors');
});

test('sweep: expires old proposals, measures finished weeks, fails a change lost by a restart, proposes for due apps; does nothing when off', async () => {
    const s = await proposed();
    s.tick(8 * DAY);
    const r = await s.ap.sweep();
    assert.equal(r.expired, 1);
    assert.equal(r.proposed, 1, 'a new week: a new proposal');
    const m = await proposed();
    await m.ap.approve(PID, m.p.id, OWNER, { wait: true });
    m.setNow(Date.parse('2026-12-29T02:00:00Z'));
    assert.equal((await m.ap.sweep()).measured, 1);
    const lost = await proposed();
    await lost.store.moveProposal(lost.p.id, ['proposed'], { status: 'making', decided_at: new Date(T0).toISOString() });
    lost.tick(2 * 3600_000);
    await lost.ap.sweep();
    assert.equal(lost.store.st.proposals[0].status, 'failed');
    assert.equal(lost.store.st.proposals[0].error_code, 'lost');
    const off = setup({ env: { AUTOPILOT_ENABLED: '' } });
    assert.deepEqual(await off.ap.sweep(), { expired: 0, measured: 0, proposed: 0, dropped: 0, skipped: {} });
});

test('admin log: totals, cost per run, approval rate and results', async () => {
    const s = await proposed();
    await s.ap.approve(PID, s.p.id, OWNER, { wait: true });
    const log = await s.ap.adminLog();
    assert.equal(log.proposals, 1);
    assert.equal(log.cost_usd_per_run, 0.0055);
    assert.equal(log.approval_rate, 1);
    assert.equal(log.log[0].user, OWNER.slice(0, 8));
    assert.equal(log.log[0].status, 'made');
});

test('the sweep is not started when Autopilot is off; it runs at its minute when on', async () => {
    assert.equal(startAutopilotSweep({ sweep: async () => ({}) }, { env: {}, log: () => {} }), null);
    let delay = null; let ran = 0;
    const h = startAutopilotSweep({ sweep: async () => { ran++; return {}; } }, { env: { AUTOPILOT_ENABLED: 'true', AUTOPILOT_MINUTE: '7' }, log: () => {}, now: () => Date.parse('2026-12-21T09:05:00Z'), setTimer: (fn, ms) => { delay = ms; return null; } });
    assert.equal(delay, 2 * 60_000);
    await h.runOnce();
    assert.equal(ran, 1);
    h.stop();
});

// --------------------------------------------------------------------------------------------------- loopback

test('loopback change: signs as the creator, sends via autopilot, reads the commit from the stream; nothing-changed is a failure', async () => {
    _resetInternalAuth();
    const seen = [];
    const app = express();
    app.use(express.json());
    app.post('/api/projects/:id/tweak', (req, res) => {
        seen.push({ auth: checkInternalAuth(req, req.body.userId), body: req.body });
        res.write(`data: ${JSON.stringify({ type: 'progress' })}\n\n`);
        res.end(`data: ${JSON.stringify(req.body.tweakDescription === 'same' ? { type: 'error', error: 'Nothing to change', nothingChanged: true } : { type: 'result', success: true, commitSha: SHA1 })}\n\n`);
    });
    app.get('/api/projects/:id/versions', (req, res) => res.json({ versions: [{ sha: SHA1 }, { sha: 'bad' }, { sha: SHA0 }] }));
    app.post('/api/projects/:id/revert/:sha', (req, res) => { seen.push({ auth: checkInternalAuth(req, req.body.userId), sha: req.params.sha }); res.json({ success: true }); });
    const srv = await listen(app);
    const lb = createLoopbackChanges({ baseUrl: srv.base });
    assert.deepEqual(await lb.tweak({ projectId: PID, userId: OWNER, text: 'Make the button bigger' }), { ok: true, commitSha: SHA1 });
    assert.deepEqual(await lb.tweak({ projectId: PID, userId: OWNER, text: 'same' }), { ok: false, code: 'nothing_changed' });
    assert.deepEqual((await lb.versions({ projectId: PID })).map((v) => v.sha), [SHA1, SHA0]);
    assert.deepEqual(await lb.revert({ projectId: PID, userId: OWNER, sha: SHA0 }), { ok: true });
    await srv.close();
    assert.equal(seen[0].auth, 'valid');
    assert.equal(seen[0].body.via, 'autopilot');
    assert.equal(seen[2].auth, 'valid');
    assert.equal(seen[2].sha, SHA0);
});

// --------------------------------------------------------------------------------------------------- routes

async function serveRoutes(s, user = OWNER) {
    const app = express();
    app.use('/api/projects/:id/autopilot', createAutopilotRouter({ autopilot: s.ap, verifyUser: async () => user, report: () => {}, now: () => T0 }));
    app.use('/api/admin/autopilot', createAutopilotAdminRouter({ autopilot: s.ap, store: s.store, key: () => 'admin-key-0123456789', report: () => {} }));
    return listen(app);
}

test('routes: card status, switch on, approve 202, undo asks to confirm, admin log needs the key', async () => {
    const s = setup();
    const srv = await serveRoutes(s);
    const j = (path, method = 'GET', body, headers = {}) => fetch(`${srv.base}${path}`, { method, headers: { 'Content-Type': 'application/json', ...headers }, body: body ? JSON.stringify(body) : undefined });
    let r = await j(`/api/projects/${PID}/autopilot`);
    let b = await r.json();
    assert.equal(r.status, 200);
    assert.equal(b.available, true);
    assert.equal(b.enabled, false);
    r = await j(`/api/projects/${PID}/autopilot`, 'PUT', { enabled: true, goal: 'returning', lang: 'de' });
    assert.deepEqual(await r.json(), { success: true, enabled: true, goal: 'returning' });
    await new Promise((res) => setTimeout(res, 10));
    b = await (await j(`/api/projects/${PID}/autopilot`)).json();
    assert.equal(b.current.status, 'proposed');
    r = await j(`/api/projects/${PID}/autopilot`, 'PUT', { goal: 'nope' });
    assert.equal(r.status, 400);
    r = await j(`/api/projects/${PID}/autopilot/proposals/${b.current.id}/approve`, 'POST');
    assert.equal(r.status, 202);
    await new Promise((res) => setTimeout(res, 10));
    s.store.st.project.published_commit = SHA2;
    r = await j(`/api/projects/${PID}/autopilot/proposals/${b.current.id}/undo`, 'POST', {});
    assert.equal(r.status, 409);
    assert.deepEqual(await r.json(), { error: 'later_changes', code: 'later_changes', laterChanges: true });
    r = await j('/api/admin/autopilot');
    assert.equal(r.status, 401);
    r = await j('/api/admin/autopilot', 'GET', undefined, { 'x-admin-secret': 'admin-key-0123456789' });
    assert.equal((await r.json()).proposals, 1);
    await srv.close();

    const anon = await serveRoutes(s, null);
    assert.equal((await fetch(`${anon.base}/api/projects/${PID}/autopilot`)).status, 401);
    await anon.close();
    const other = await serveRoutes(s, OTHER);
    assert.deepEqual(await (await fetch(`${other.base}/api/projects/${PID}/autopilot`)).json(), { available: false });
    await other.close();
});

test('routes: the table missing (migration not applied) is a 503 "not available", never a 500', async () => {
    const s = setup();
    s.store.setting = async () => { throw Object.assign(new Error('x'), { code: '42P01' }); };
    const srv = await serveRoutes(s);
    const r = await fetch(`${srv.base}/api/projects/${PID}/autopilot`);
    assert.equal(r.status, 503);
    await srv.close();
});
