// The Autopilot Pro gate with a grandfather window (lib/autopilot.js): AUTOPILOT_PRO_GATE, AUTOPILOT_GATE_START, AUTOPILOT_GRANDFATHER_DAYS.
import '../helpers/env.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { autopilotConfig, grandfatheredUntil, madeBeforeGate, createAutopilot } from '../../lib/autopilot.js';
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
const GATE_ENV = { AUTOPILOT_ENABLED: 'true', AUTOPILOT_PRO_GATE: 'true', AUTOPILOT_GATE_START: new Date(GATE).toISOString() };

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
    };
    const calls = []; const events = [];
    const fetchImpl = async (url, init) => { calls.push(JSON.parse(init.body)); return { ok: true, status: 200, json: async () => ({ model: 'm', usage: { input_tokens: 10, output_tokens: 10 }, content: [{ type: 'text', text: JSON.stringify(GOOD) }] }) }; };
    const changes = { async tweak() { return { ok: true, commitSha: SHA1 }; }, async versions() { return [{ sha: SHA1 }, { sha: SHA0 }]; }, async revert() { return { ok: true }; } };
    const ap = createAutopilot({ store, costGuard: { book: async () => ({ ok: true, release: async () => {} }) }, changes, fetchImpl, getApiKey: () => 'fake-key-for-tests',
        env, now: () => clock, log: () => {}, events: { emit: (name, e) => events.push([name, e.props]) }, isPro: async () => pro });
    return { ap, st, calls, events, tick: (ms) => { clock += ms; } };
}
const hits = (events) => events.filter(([n]) => n === 'autopilot_gate_hit');

test('config: gate start parses an ISO time, grandfather days default 14 and accept 0; junk is ignored', () => {
    assert.equal(autopilotConfig({}).gateStart, null);
    assert.equal(autopilotConfig({}).grandfatherDays, 14);
    assert.equal(autopilotConfig({ AUTOPILOT_GATE_START: 'soon' }).gateStart, null);
    assert.equal(autopilotConfig(GATE_ENV).gateStart, GATE);
    assert.equal(autopilotConfig({ AUTOPILOT_GRANDFATHER_DAYS: '0' }).grandfatherDays, 0);
    assert.equal(autopilotConfig({ AUTOPILOT_GRANDFATHER_DAYS: '-3' }).grandfatherDays, 14);
    assert.equal(autopilotConfig({ AUTOPILOT_GRANDFATHER_DAYS: '30' }).grandfatherDays, 30);
});

test('grandfatheredUntil: only with the gate on and a start, only for a setting made before it and on now', () => {
    const c = autopilotConfig(GATE_ENV);
    assert.equal(grandfatheredUntil({ enabled: true, created_at: BEFORE }, c), GATE + 14 * DAY);
    assert.equal(grandfatheredUntil({ enabled: false, created_at: BEFORE }, c), null);
    assert.equal(grandfatheredUntil({ enabled: true, created_at: AFTER }, c), null);
    assert.equal(grandfatheredUntil({ enabled: true, created_at: BEFORE }, autopilotConfig({ ...GATE_ENV, AUTOPILOT_PRO_GATE: '' })), null);
    assert.equal(grandfatheredUntil({ enabled: true, created_at: BEFORE }, autopilotConfig({ ...GATE_ENV, AUTOPILOT_GATE_START: '' })), null);
    assert.equal(madeBeforeGate({ created_at: BEFORE }, c), true);
    assert.equal(madeBeforeGate({ created_at: AFTER }, c), false);
    assert.equal(madeBeforeGate({ created_at: BEFORE }, autopilotConfig({})), false);
});

test('gate OFF (today): status, propose and approve behave exactly as before; no gate fields set, no gate hits', async () => {
    const s = setup({ env: { AUTOPILOT_ENABLED: 'true' }, setting: { enabled: true, created_at: AFTER } });
    const st = await s.ap.status(PID, OWNER);
    assert.equal(st.needs_pro, false); assert.equal(st.pro_gate, false); assert.equal(st.paused, false); assert.equal(st.grandfathered_until, null);
    const r = await s.ap.propose(PID);
    assert.ok(r.made);
    await s.ap.approve(PID, r.made.id, OWNER, { wait: true });
    assert.equal(s.st.proposals[0].status, 'made');
    assert.equal(hits(s.events).length, 0);
});

test('gate ON, grandfathered: proposals continue until the window ends, then paused with reason needs_pro; status says so', async () => {
    const s = setup({ setting: { enabled: true, created_at: BEFORE } });
    let st = await s.ap.status(PID, OWNER);
    assert.equal(st.needs_pro, false); assert.equal(st.paused, false); assert.equal(st.pro_gate, true);
    assert.equal(st.grandfathered_until, new Date(GATE + 14 * DAY).toISOString());
    assert.ok((await s.ap.propose(PID)).made);
    s.st.proposals[0].status = 'skipped';
    s.tick(13 * DAY); // past the window (gate + 15 days)
    assert.deepEqual(await s.ap.propose(PID), { skipped: 'needs_pro' });
    assert.equal(s.calls.length, 1, 'no model call for a paused app');
    st = await s.ap.status(PID, OWNER);
    assert.equal(st.needs_pro, true); assert.equal(st.paused, true); assert.equal(st.grandfathered_until, null);
    assert.equal(st.enabled, true, 'the setting is never switched off by the gate');
    assert.ok(hits(s.events).length >= 1);
    assert.deepEqual(hits(s.events)[0][1], { needs_pro: true, surface: 'sweep' });
});

test('gate ON, a grandfathered app may change its goal, but switching on again needs Pro', async () => {
    const s = setup({ setting: { enabled: true, created_at: BEFORE } });
    await s.ap.configure(PID, OWNER, { goal: 'returning' });
    assert.equal(s.st.settings.get(PID).goal, 'returning');
    await s.ap.configure(PID, OWNER, { enabled: false });
    await assert.rejects(s.ap.configure(PID, OWNER, { enabled: true }), { code: 'needs_pro', status: 402 });
});

test('gate ON, not grandfathered and not Pro: switching on is 402 and records one gate hit per surface per day', async () => {
    const s = setup();
    await assert.rejects(s.ap.configure(PID, OWNER, { enabled: true, surface: 'android' }), { code: 'needs_pro' });
    await assert.rejects(s.ap.configure(PID, OWNER, { enabled: true, surface: 'android' }), { code: 'needs_pro' });
    await s.ap.status(PID, OWNER, { surface: 'web' }); await s.ap.status(PID, OWNER, { surface: 'web' });
    await s.ap.status(PID, OWNER, { surface: 'nonsense' });
    assert.deepEqual(hits(s.events).map(([, p]) => p.surface), ['android', 'web', 'api']);
    s.tick(DAY);
    await s.ap.status(PID, OWNER, { surface: 'web' });
    assert.equal(hits(s.events).length, 4, 'a new day counts again');
});

test('gate ON, Pro: everything works and nothing is a gate hit', async () => {
    const s = setup({ pro: true });
    await s.ap.configure(PID, OWNER, { enabled: true });
    await new Promise((r) => setTimeout(r, 5));
    const st = await s.ap.status(PID, OWNER);
    assert.equal(st.needs_pro, false); assert.equal(st.paused, false); assert.equal(st.grandfathered_until, null);
    assert.equal(s.st.proposals.length, 1);
    await s.ap.approve(PID, s.st.proposals[0].id, OWNER, { wait: true });
    assert.equal(s.st.proposals[0].status, 'made');
    assert.equal(hits(s.events).length, 0);
});

test('gate ON: a proposal made before the gate can be approved by anyone; one made after needs Pro (or the window); undo and skip are never gated', async () => {
    const before = { id: '00000000-0000-4000-8000-0000000000b1', project_id: PID, user_id: OWNER, goal: 'visitors', status: 'proposed', change_text: GOOD.change, created_at: new Date(GATE - DAY).toISOString() };
    const s = setup({ now: GATE + 2 * DAY, setting: { enabled: false, created_at: AFTER }, proposals: [before] });
    await s.ap.approve(PID, before.id, OWNER, { wait: true });
    assert.equal(s.st.proposals[0].status, 'made');
    await s.ap.undo(PID, before.id, OWNER, { confirm: true });
    assert.equal(s.st.proposals[0].status, 'reverted', 'undo works without Pro');

    const after = { ...before, id: '00000000-0000-4000-8000-0000000000b2', created_at: new Date(GATE + DAY).toISOString() };
    const t = setup({ setting: { enabled: true, created_at: AFTER }, proposals: [after] });
    await assert.rejects(t.ap.approve(PID, after.id, OWNER), { code: 'needs_pro', status: 402 });
    assert.equal(t.st.proposals[0].status, 'proposed', 'still open: Pro, then approve');
    await t.ap.skip(PID, after.id, OWNER);
    assert.equal(t.st.proposals[0].status, 'skipped', 'skip works without Pro');

    const g = setup({ setting: { enabled: true, created_at: BEFORE }, proposals: [after] });
    await g.ap.approve(PID, after.id, OWNER, { wait: true });
    assert.equal(g.st.proposals[0].status, 'made', 'inside the grandfather window it can be approved');
});

test('gate ON without a gate start: no grandfathering, every non-Pro app pauses', async () => {
    const s = setup({ env: { AUTOPILOT_ENABLED: 'true', AUTOPILOT_PRO_GATE: 'true' }, setting: { enabled: true, created_at: BEFORE } });
    assert.deepEqual(await s.ap.propose(PID), { skipped: 'needs_pro' });
    assert.equal((await s.ap.status(PID, OWNER)).paused, true);
});

test('measuring a made change still happens for a paused app (the sweep is not gated for it)', async () => {
    const made = { id: '00000000-0000-4000-8000-0000000000c1', project_id: PID, user_id: OWNER, goal: 'visitors', status: 'made', sha_before: SHA0, sha_after: SHA1,
        created_at: new Date(GATE - 10 * DAY).toISOString(), made_at: new Date(GATE - 9 * DAY).toISOString(), before_value: 3, before_visitors: 3 };
    const s = setup({ setting: { enabled: true, created_at: AFTER }, proposals: [made] });
    const out = await s.ap.sweep();
    assert.equal(out.measured, 1);
    assert.equal(s.st.proposals[0].status, 'measured');
    assert.equal(out.skipped.needs_pro, 1);
});
