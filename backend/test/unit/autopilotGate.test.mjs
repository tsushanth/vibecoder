// The Autopilot Pro gate with monthly credits (lib/autopilot.js): AUTOPILOT_PRO_GATE, AUTOPILOT_CREDITS_*, AUTOPILOT_GATE_START.
import '../helpers/env.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { autopilotConfig, monthOf, creditsSpent, createAutopilot } from '../../lib/autopilot.js';
import { zip, file } from '../helpers/zip.mjs';

const OWNER = '82415a1a-097e-4290-9fbf-0e4a959b6d05';
const PID = '11111111-1111-4111-8111-111111111111';
const SHA0 = 'a'.repeat(40); const SHA1 = 'b'.repeat(40);
const BUNDLE = zip([file('index.html', '<html><body><h1>Plant watering log</h1><button id="add">Add plant</button></body></html>')]);
const DAY = 86_400_000;
const GATE = Date.parse('2026-12-21T00:00:00Z');
const BEFORE = new Date(GATE - 3 * DAY).toISOString();
const AFTER = new Date(GATE + DAY).toISOString();
const GOOD = { change: 'Make the first screen say in one line what the app does.', change_en: 'Make the first screen say in one line what the app does.', reason: 'Most visitors leave in seconds: a clear first line should keep more of them.', risk: 'copy' };
const GATE_ENV = { AUTOPILOT_ENABLED: 'true', AUTOPILOT_PRO_GATE: 'true' };

function setup({ env = GATE_ENV, pro = false, now = GATE + 2 * DAY, setting = null, proposals = [] } = {}) {
    let clock = now; let n = 0;
    const st = { settings: new Map(), proposals: proposals.map((p) => ({ ...p })) };
    if (setting) st.settings.set(PID, { project_id: PID, user_id: OWNER, goal: 'visitors', ...setting });
    const store = {
        async project() { return { id: PID, creator_id: OWNER, initial_prompt: 'plants', bundle: BUNDLE, published_url: 'https://p.vibebuild.cc', published_commit: SHA0 }; },
        async setting(pid) { return st.settings.get(pid) || null; },
        async saveSetting(row) { const prev = st.settings.get(row.project_id); const r = { created_at: prev?.created_at || new Date(clock).toISOString(), ...row }; st.settings.set(row.project_id, r); return { ...r }; },
        async enabledSettings() { return [...st.settings.values()].filter((s) => s.enabled); },
        async proposals() { return st.proposals.map((p) => ({ ...p })).sort((a, b) => b.created_at.localeCompare(a.created_at)); },
        async proposal(id) { const p = st.proposals.find((x) => x.id === id); return p ? { ...p } : null; },
        async insertProposal(row) { const r = { id: `00000000-0000-4000-8000-${String(++n).padStart(12, '0')}`, created_at: new Date(clock).toISOString(), ...row }; st.proposals.push(r); return { row: { ...r } }; },
        async moveProposal(id, from, patch) { const p = st.proposals.find((x) => x.id === id); if (!p || !from.includes(p.status)) return null; Object.assign(p, patch); return { ...p }; },
        async byStatus(s) { return st.proposals.filter((p) => s.includes(p.status)); },
        async recent() { return []; },
        async metric() { return { visitors: 5, returning: 1, signups: 0 }; },
        async creditRows(uid, from) { return st.proposals.filter((p) => p.user_id === uid && (p.created_at >= from || (p.decided_at || '') >= from)).map((p) => ({ status: p.status, created_at: p.created_at, decided_at: p.decided_at || null })); },
    };
    const calls = []; const events = [];
    const fetchImpl = async (url, init) => { calls.push(JSON.parse(init.body)); return { ok: true, status: 200, json: async () => ({ model: 'm', usage: { input_tokens: 10, output_tokens: 10 }, content: [{ type: 'text', text: JSON.stringify(GOOD) }] }) }; };
    const changes = { async tweak() { return { ok: true, commitSha: SHA1 }; }, async versions() { return [{ sha: SHA1 }, { sha: SHA0 }]; }, async revert() { return { ok: true }; } };
    const ap = createAutopilot({ store, costGuard: { book: async () => ({ ok: true, release: async () => {} }) }, changes, fetchImpl, getApiKey: () => 'fake-key-for-tests',
        env, now: () => clock, log: () => {}, events: { emit: (name, e) => events.push([name, e.props]) }, isPro: async () => pro });
    return { ap, st, calls, events, tick: (ms) => { clock += ms; } };
}
const hits = (events) => events.filter(([n]) => n === 'autopilot_gate_hit');
const COST = { idea: 1, change: 3 };
const P = (i, at, status = 'skipped', decided = null) => ({ id: `00000000-0000-4000-8000-0000000009${String(i).padStart(2, '0')}`, project_id: PID, user_id: OWNER, goal: 'visitors', status, change_text: GOOD.change, week: `w${i}`, created_at: new Date(at).toISOString(), decided_at: decided ? new Date(decided).toISOString() : null });
const NOW = Date.parse('2026-12-28T09:00:00Z');

test('config: credits default free 20, Pro 250, idea 1, change 3; env can change them; gate start optional', () => {
    assert.deepEqual(autopilotConfig({}).credits, { free: 20, pro: 250, idea: 1, change: 3 });
    assert.deepEqual(autopilotConfig({ AUTOPILOT_CREDITS_FREE: '10', AUTOPILOT_CREDITS_PRO: '190', AUTOPILOT_CREDIT_COST_IDEA: '0', AUTOPILOT_CREDIT_COST_CHANGE: 'x' }).credits, { free: 10, pro: 190, idea: 1, change: 3 });
    assert.equal(autopilotConfig({}).gateStart, null);
    assert.equal(autopilotConfig({ AUTOPILOT_GATE_START: new Date(GATE).toISOString() }).gateStart, GATE);
    assert.deepEqual(monthOf(Date.parse('2026-12-31T23:00:00Z')), { from: '2026-12-01T00:00:00.000Z', next: '2027-01-01T00:00:00.000Z' });
});

test('creditsSpent: an idea shown costs 1, a change made or running 3; dropped ideas and failed changes are free; only this month', () => {
    const from = '2026-12-01T00:00:00.000Z';
    const rows = [
        { status: 'skipped', created_at: '2026-12-02T00:00:00Z' },                                  // 1
        { status: 'made', created_at: '2026-12-03T00:00:00Z', decided_at: '2026-12-03T01:00:00Z' },  // 1 + 3
        { status: 'failed', created_at: '2026-12-04T00:00:00Z', decided_at: '2026-12-04T01:00:00Z' },// 1
        { status: 'dropped', created_at: '2026-12-05T00:00:00Z' },                                  // 0
        { status: 'reverted', created_at: '2026-11-29T00:00:00Z', decided_at: '2026-12-01T02:00:00Z' }, // 3 (idea was last month)
        { status: 'proposed', created_at: '2026-11-20T00:00:00Z' },                                 // 0
    ];
    assert.equal(creditsSpent(rows, from, COST), 9);
});

test('gate OFF (today): no credits shown or counted; status, propose and approve behave exactly as before; no gate hits', async () => {
    const s = setup({ env: { AUTOPILOT_ENABLED: 'true' }, setting: { enabled: true, created_at: AFTER } });
    const st = await s.ap.status(PID, OWNER);
    assert.equal(st.needs_pro, false); assert.equal(st.pro_gate, false); assert.equal(st.paused, false);
    assert.equal(st.credits, null); assert.equal(st.needs_pro_reason, null); assert.equal(st.grandfathered_until, null);
    for (let i = 0; i < 30; i++) s.st.proposals.push(P(50 + i, Date.now() - 1000, 'made', Date.now() - 500));
    s.st.proposals.forEach((p) => { p.week = 'old'; p.status = p.status === 'made' ? 'measured' : p.status; });
    const r = await s.ap.propose(PID);
    assert.ok(r.made, 'no credit limit while the gate is off');
    await s.ap.approve(PID, r.made.id, OWNER, { wait: true });
    assert.equal(s.st.proposals.at(-1).status, 'made');
    assert.equal(hits(s.events).length, 0);
});

test('free account, gate ON: the balance shows; ideas and changes spend it; at zero paused with needs_pro reason credits; resets next month', async () => {
    const used = [1, 2, 3, 4].map((i) => P(i, NOW - i * DAY, 'made', NOW - i * DAY + 1000)); // 4 x (1 + 3) = 16
    const s = setup({ now: NOW, setting: { enabled: true, created_at: BEFORE }, proposals: used });
    let st = await s.ap.status(PID, OWNER);
    assert.deepEqual(st.credits, { plan: 'free', left: 4, grant: 20, spent: 16, resets_at: '2027-01-01T00:00:00.000Z', cost: { idea: 1, change: 3, undo: 0 }, pro_grant: 250 });
    assert.equal(st.needs_pro, false);
    s.st.proposals.forEach((p) => { p.week = 'old'; p.status = 'measured'; });
    const r = await s.ap.propose(PID);
    assert.ok(r.made, 'an idea costs 1 (3 left)');
    await s.ap.approve(PID, r.made.id, OWNER, { wait: true });
    assert.equal((await s.ap.status(PID, OWNER)).credits.left, 0);
    s.st.proposals.forEach((p) => { p.week = 'old'; p.status = 'measured'; });
    assert.deepEqual(await s.ap.propose(PID), { skipped: 'no_credits' });
    assert.equal(s.calls.length, 1, 'no model call without credits');
    st = await s.ap.status(PID, OWNER);
    assert.equal(st.needs_pro, true); assert.equal(st.needs_pro_reason, 'credits'); assert.equal(st.paused, true); assert.equal(st.enabled, true);
    assert.deepEqual(hits(s.events).find(([, p]) => p.surface === 'sweep')[1], { needs_pro: true, surface: 'sweep' });
    s.tick(5 * DAY);
    st = await s.ap.status(PID, OWNER);
    assert.equal(st.credits.left, 20); assert.equal(st.needs_pro, false);
});

test('approve needs the change price: 2 credits left -> 402 needs_pro with cost, left and reset; undo and skip stay free', async () => {
    const used = [1, 2, 3, 4].map((i) => P(i, NOW - i * DAY, 'made', NOW - i * DAY + 1000)); // 16
    const open = { ...P(9, NOW - 1000, 'proposed'), week: 'now' };                                  // +1 = 17
    const extra = P(8, NOW - 2000, 'skipped');                                                      // +1 = 18 -> 2 left
    const s = setup({ now: NOW, setting: { enabled: true, created_at: BEFORE }, proposals: [...used, extra, open] });
    await assert.rejects(s.ap.approve(PID, open.id, OWNER), { code: 'needs_pro', status: 402, reason: 'credits', cost: 3, left: 2, resetsAt: '2027-01-01T00:00:00.000Z' });
    assert.equal(s.st.proposals.find((p) => p.id === open.id).status, 'proposed', 'nothing charged, nothing run');
    await s.ap.skip(PID, open.id, OWNER);
    assert.equal(s.st.proposals.find((p) => p.id === open.id).status, 'skipped');
    await s.ap.undo(PID, used[0].id, OWNER, { confirm: true }).catch((e) => assert.equal(e.code, 'cannot_undo'));
});

test('a failed change gives its credits back', async () => {
    const s = setup({ now: NOW, setting: { enabled: true, created_at: BEFORE } });
    s.st.proposals.push({ ...P(1, NOW - 1000, 'failed', NOW - 500) });
    assert.equal((await s.ap.status(PID, OWNER)).credits.spent, 1);
});

test('Pro: the larger grant, shown; at zero it is no_credits (not needs_pro) and no gate hit', async () => {
    const s = setup({ pro: true, now: NOW });
    await s.ap.configure(PID, OWNER, { enabled: true });
    await new Promise((r) => setTimeout(r, 5));
    let st = await s.ap.status(PID, OWNER);
    assert.equal(st.credits.plan, 'pro'); assert.equal(st.credits.grant, 250); assert.equal(st.credits.left, 249);
    for (let i = 0; i < 70; i++) s.st.proposals.push(P(10 + i, NOW - 5000, 'made', NOW - 4000));
    st = await s.ap.status(PID, OWNER);
    assert.equal(st.credits.left, 0); assert.equal(st.needs_pro, false); assert.equal(st.paused, true);
    await s.ap.configure(PID, OWNER, { enabled: false });
    await assert.rejects(s.ap.configure(PID, OWNER, { enabled: true }), { code: 'no_credits', status: 402 });
    assert.equal(hits(s.events).length, 0);
});

test('switching on needs credits for one idea; an app already on may change its goal at zero', async () => {
    const all = [1, 2, 3, 4, 5].map((i) => P(i, NOW - i * DAY, 'made', NOW - i * DAY + 1000)); // 20
    const s = setup({ now: NOW, setting: { enabled: true, created_at: BEFORE }, proposals: all });
    await s.ap.configure(PID, OWNER, { goal: 'returning' });
    assert.equal(s.st.settings.get(PID).goal, 'returning');
    await s.ap.configure(PID, OWNER, { enabled: false });
    await assert.rejects(s.ap.configure(PID, OWNER, { enabled: true, surface: 'android' }), { code: 'needs_pro', reason: 'credits' });
    const fresh = setup({ now: NOW });
    await fresh.ap.configure(PID, OWNER, { enabled: true });
    assert.equal(fresh.st.settings.get(PID).enabled, true);
});

test('AUTOPILOT_GATE_START: nothing before it is charged', async () => {
    const start = NOW - 2 * DAY;
    const before = [1, 2, 3, 4, 5].map((i) => P(i, start - i * 1000, 'made', start - i * 1000 + 10));
    const s = setup({ now: NOW, env: { ...GATE_ENV, AUTOPILOT_GATE_START: new Date(start).toISOString() }, proposals: before });
    assert.equal((await s.ap.status(PID, OWNER)).credits.left, 20);
});

test('gate hits: once per person, surface and day (free accounts only)', async () => {
    const all = [1, 2, 3, 4, 5].map((i) => P(i, NOW - i * DAY, 'made', NOW - i * DAY + 1000));
    const s = setup({ now: NOW, proposals: all });
    await assert.rejects(s.ap.configure(PID, OWNER, { enabled: true, surface: 'android' }), { code: 'needs_pro' });
    await assert.rejects(s.ap.configure(PID, OWNER, { enabled: true, surface: 'android' }), { code: 'needs_pro' });
    await s.ap.status(PID, OWNER, { surface: 'web' }); await s.ap.status(PID, OWNER, { surface: 'web' });
    await s.ap.status(PID, OWNER, { surface: 'nonsense' });
    assert.deepEqual(hits(s.events).map(([, p]) => p.surface), ['android', 'web', 'api']);
    s.tick(DAY);
    await s.ap.status(PID, OWNER, { surface: 'web' });
    assert.equal(hits(s.events).length, 4, 'a new day counts again');
});

test('measuring a made change still happens for a paused app (the sweep is not gated for it)', async () => {
    const all = [1, 2, 3, 4, 5].map((i) => P(i, NOW - i * DAY, 'measured', NOW - i * DAY + 1000));
    const made = { id: '00000000-0000-4000-8000-0000000000c1', project_id: PID, user_id: OWNER, goal: 'visitors', status: 'made', sha_before: SHA0, sha_after: SHA1, week: 'x',
        created_at: new Date(NOW - 10 * DAY).toISOString(), made_at: new Date(NOW - 9 * DAY).toISOString(), before_value: 3, before_visitors: 3 };
    const s = setup({ now: NOW, setting: { enabled: true, created_at: AFTER }, proposals: [...all, made] });
    const out = await s.ap.sweep();
    assert.equal(out.measured, 1);
    assert.equal(s.st.proposals.at(-1).status, 'measured');
    assert.equal(out.skipped.no_credits, 1);
});

test('account credits (app notice): null while the gate is off; the balance and both grants while it is on', async () => {
    assert.equal(await setup({ env: { AUTOPILOT_ENABLED: 'true' } }).ap.account(OWNER), null);
    assert.equal(await setup({ env: { AUTOPILOT_PRO_GATE: 'true' } }).ap.account(OWNER), null, 'Autopilot itself off');
    const s = setup({ now: NOW, proposals: [P(1, NOW - DAY, 'made', NOW - DAY + 1000)] });
    assert.deepEqual(await s.ap.account(OWNER), { plan: 'free', left: 16, grant: 20, resets_at: '2027-01-01T00:00:00.000Z', cost: { idea: 1, change: 3, undo: 0 }, free_grant: 20, pro_grant: 250 });
    assert.equal((await setup({ now: NOW, pro: true }).ap.account(OWNER)).left, 250);
});

test('first idea at switch-on costs the normal 1 idea credit (gate on)', async () => {
    const s = setup();
    await s.ap.configure(PID, OWNER, { enabled: true, goal: 'visitors' });
    assert.equal(s.st.proposals.length, 1, 'the first idea is made before configure returns');
    const st = await s.ap.status(PID, OWNER);
    assert.equal(st.credits.spent, 1);
    assert.equal(st.credits.left, 19);
});
