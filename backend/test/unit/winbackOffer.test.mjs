// Win-back offer for Autopilot's Pro (lib/winbackOffer.js, routes/offers.routes.js).
import '../helpers/env.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import { decide, holdoutArm, winbackEnabled, winbackRule, createWinbackOffer, loadSignals, HOLDOUT_PERCENT, DAILY_NEW_OFFER_CAP, WINBACK_TAG } from '../../lib/winbackOffer.js';
import { createOffersRouter } from '../../routes/offers.routes.js';
import { checkoutDecision } from '../../lib/autopilotCheckout.js';
import { listen } from '../helpers/http.mjs';

const NOW = new Date('2026-12-21T12:00:00Z');
const GATE = { AUTOPILOT_ENABLED: 'true', AUTOPILOT_PRO_GATE: 'true' };
const OK = { activeDays: 4, published: true, autopilotUsed: false, gateHits: 0, everPaid: false, accountAgeDays: 30, internal: false };
const ids = (n) => Array.from({ length: n }, (_, i) => `00000000-0000-4000-8000-${String(i).padStart(12, '0')}`);
const offerUser = ids(50).find((u) => holdoutArm(u) === 'offer');
const holdoutUser = ids(50).find((u) => holdoutArm(u) === 'holdout');

test('switches: on by default, WINBACK_OFFER=off turns it off; the rule is wide by default, autopilot by choice', () => {
    assert.equal(winbackEnabled({}), true);
    assert.equal(winbackEnabled({ WINBACK_OFFER: 'off' }), false);
    assert.equal(winbackRule({}), 'wide');
    assert.equal(winbackRule({ WINBACK_RULE: 'autopilot' }), 'autopilot');
    assert.equal(winbackRule({ WINBACK_RULE: 'junk' }), 'wide');
});

test('holdout: deterministic sha256(userId:winback14), about 25%', () => {
    const all = ids(4000);
    const share = all.filter((u) => holdoutArm(u) === 'holdout').length / all.length;
    assert.ok(Math.abs(share - HOLDOUT_PERCENT / 100) < 0.03, `share ${share}`);
    assert.equal(holdoutArm(all[7]), holdoutArm(all[7]));
});

test('decide: wide rule = 3+ active days and a published app; exclusions as ScribeAI', () => {
    const d = (s, g = null, shows = 0, o = {}) => decide(offerUser, { ...OK, ...s }, g, shows, { now: NOW, ...o });
    assert.deepEqual(d({}), { eligible: true, tagged: true, arm: 'offer', reason: 'eligible' });
    assert.equal(d({}, null, 0, { gateOn: false }).reason, 'gate_off');
    assert.equal(d({}, null, 0, { enabled: false }).reason, 'off');
    assert.equal(d({ everPaid: true }).reason, 'paid');
    assert.equal(d({ internal: true }).reason, 'internal');
    assert.equal(d({ accountAgeDays: 3 }).reason, 'account_too_new');
    assert.equal(d({ accountAgeDays: null }).reason, 'account_too_new');
    assert.equal(d({ activeDays: 2 }).reason, 'not_frequent');
    assert.equal(d({ published: false }).reason, 'not_published');
    assert.equal(d({}, { accepted_at: NOW.toISOString() }).reason, 'offer_used');
    assert.equal(d({}, { first_shown_at: '2026-11-01T00:00:00Z' }).reason, 'already_offered');
    assert.equal(d({}, null, DAILY_NEW_OFFER_CAP).reason, 'daily_cap');
    assert.equal(d({}, { first_shown_at: '2026-12-20T00:00:00Z', arm: 'offer' }, DAILY_NEW_OFFER_CAP).eligible, true, 'the cap is for first showings only');
    assert.equal(decide(holdoutUser, OK, null, 0, { now: NOW }).reason, 'holdout');
    assert.equal(decide(holdoutUser, OK, null, 0, { now: NOW }).tagged, true);
    // force_eligible: skips score and holdout, never the paid rule or the gate
    assert.equal(decide(holdoutUser, { ...OK, activeDays: 0 }, { force_eligible: true }, 0, { now: NOW }).eligible, true);
    assert.equal(decide(holdoutUser, { ...OK, everPaid: true }, { force_eligible: true }, 0, { now: NOW }).eligible, false);
    assert.equal(decide(holdoutUser, OK, { force_eligible: true }, 0, { now: NOW, gateOn: false }).eligible, false);
});

test('decide: the autopilot rule also needs Autopilot switched on or a gate hit', () => {
    const d = (s) => decide(offerUser, { ...OK, ...s }, null, 0, { now: NOW, rule: 'autopilot' });
    assert.equal(d({}).reason, 'no_autopilot');
    assert.equal(d({ autopilotUsed: true }).eligible, true);
    assert.equal(d({ gateHits: 1 }).eligible, true);
});

function fakeDb({ events = [], published = [{ id: 'p' }], settings = [], subs = [], grant = null, missing = false } = {}) {
    const writes = [];
    const q = (table) => {
        const chain = { table, filters: [] };
        const result = () => {
            if (table === 'app_events') return { data: events, error: null };
            if (table === 'projects') return { data: published, error: null };
            if (table === 'vibebuild_autopilot_settings') return { data: settings, error: null };
            if (table === 'user_subscriptions') return { data: subs, error: null };
            if (table === 'offer_grants') return missing ? { data: null, error: { code: 'PGRST205' } } : { data: chain.single ? grant : [], error: null };
            return { data: [], error: null };
        };
        Object.assign(chain, {
            select() { return chain; }, eq() { return chain; }, gte() { return chain; }, not() { return chain; }, limit() { return chain; },
            maybeSingle() { chain.single = true; return chain; },
            insert(row) { writes.push(['insert', table, row]); return Promise.resolve({ error: null }); },
            update(patch) { writes.push(['update', table, patch]); return { eq: () => ({ eq: () => Promise.resolve({ error: null }) }) }; },
            then(res, rej) { return Promise.resolve(result()).then(res, rej); },
        });
        return chain;
    };
    return { from: q, writes };
}
const days = (n) => Array.from({ length: n }, (_, i) => ({ event: 'app_open', created_at: `2026-12-${String(10 + i).padStart(2, '0')}T10:00:00Z` }));
const getUser = async () => ({ created_at: '2026-10-01T00:00:00Z', email: 'someone@example.com' });

test('loadSignals: distinct days, published, autopilot use, gate hits, any subscription row counts as paid', async () => {
    const s = await loadSignals(offerUser, { db: fakeDb({ events: [...days(3), { event: 'autopilot_gate_hit', created_at: '2026-12-12T11:00:00Z' }] }), getUser, now: NOW });
    assert.equal(s.activeDays, 3); assert.equal(s.published, true); assert.equal(s.gateHits, 1); assert.equal(s.autopilotUsed, false); assert.equal(s.everPaid, false);
    assert.ok(s.accountAgeDays > 80);
    const p = await loadSignals(offerUser, { db: fakeDb({ subs: [{ user_id: offerUser }], settings: [{ project_id: 'x' }] }), getUser, now: NOW });
    assert.equal(p.everPaid, true); assert.equal(p.autopilotUsed, true);
    const i = await loadSignals(offerUser, { db: fakeDb(), getUser, isInternal: async () => { throw new Error('down'); }, now: NOW });
    assert.equal(i.internal, true, 'a failed internal check never offers');
});

test('eligibility: gate unset -> eligible:false gate_off and nothing read or written', async () => {
    let touched = false;
    const w = createWinbackOffer({ getClient: () => { touched = true; return fakeDb(); }, getUser, env: { AUTOPILOT_ENABLED: 'true' }, now: () => NOW, log: () => {} });
    assert.deepEqual(await w.eligibility(offerUser), { eligible: false, offerTag: WINBACK_TAG, arm: 'offer', reason: 'gate_off' });
    assert.equal(touched, false);
    const off = createWinbackOffer({ getClient: () => fakeDb(), getUser, env: { ...GATE, WINBACK_OFFER: 'off' }, now: () => NOW, log: () => {} });
    assert.equal((await off.eligibility(offerUser)).reason, 'off');
});

test('eligibility: gate on, tagged offer arm gets a grant row; holdout gets a row and one holdout event; tables missing -> off', async () => {
    const db = fakeDb({ events: days(4) });
    const w = createWinbackOffer({ getClient: () => db, getUser, env: GATE, now: () => NOW, log: () => {} });
    assert.equal((await w.eligibility(offerUser)).eligible, true);
    assert.deepEqual(db.writes.map(([k, t, r]) => [k, t, r.arm]), [['insert', 'offer_grants', 'offer']]);
    const db2 = fakeDb({ events: days(4) });
    const h = createWinbackOffer({ getClient: () => db2, getUser, env: GATE, now: () => NOW, log: () => {} });
    const r = await h.eligibility(holdoutUser);
    assert.equal(r.eligible, false); assert.equal(r.reason, 'holdout');
    assert.deepEqual(db2.writes.map(([k, t]) => [k, t]), [['insert', 'offer_grants'], ['insert', 'offer_events']]);
    const m = createWinbackOffer({ getClient: () => fakeDb({ missing: true }), getUser, env: GATE, now: () => NOW, log: () => {} });
    assert.equal((await m.eligibility(offerUser)).reason, 'off');
    const bad = createWinbackOffer({ getClient: () => { throw new Error('db down'); }, getUser, env: GATE, now: () => NOW, log: () => {} });
    assert.equal((await bad.eligibility(offerUser)).reason, 'unknown_usage');
});

test('client events: only known events, only with a grant row', async () => {
    const db = fakeDb({ grant: { arm: 'offer', shown_count: 0 } });
    const w = createWinbackOffer({ getClient: () => db, getUser, env: GATE, now: () => NOW, log: () => {} });
    assert.equal(await w.recordClientEvent(offerUser, 'junk'), false);
    assert.equal(await w.recordClientEvent(offerUser, 'offer_shown'), true);
    assert.equal(db.writes[0][2].first_shown_at, NOW.toISOString());
    assert.equal(db.writes[0][2].shown_count, 1);
    const none = createWinbackOffer({ getClient: () => fakeDb({ grant: null }), getUser, env: GATE, now: () => NOW, log: () => {} });
    assert.equal(await none.recordClientEvent(offerUser, 'offer_shown'), false);
});

test('routes: 401 without a token, the answer with one, 400 for an unknown event, 204 for a known one', async () => {
    const seen = [];
    const winback = { eligibility: async (u) => ({ eligible: false, offerTag: WINBACK_TAG, arm: 'offer', reason: 'gate_off', u }), recordClientEvent: async (u, e) => { seen.push(e); return true; } };
    const app = express();
    app.use('/api/offers', createOffersRouter({ winback, verifyUser: async (req) => (req.headers.authorization === 'Bearer good' ? offerUser : null) }));
    const srv = await listen(app);
    try {
        assert.equal((await fetch(`${srv.base}/api/offers/winback`)).status, 401);
        assert.equal((await fetch(`${srv.base}/api/offers/winback/events`, { method: 'POST' })).status, 401);
        const ok = await fetch(`${srv.base}/api/offers/winback`, { headers: { authorization: 'Bearer good' } });
        assert.equal(ok.status, 200);
        const body = await ok.json();
        assert.equal(body.success, true); assert.equal(body.eligible, false); assert.equal(body.offerTag, 'winback14');
        const post = (b) => fetch(`${srv.base}/api/offers/winback/events`, { method: 'POST', headers: { authorization: 'Bearer good', 'content-type': 'application/json' }, body: JSON.stringify(b) });
        assert.equal((await post({ event: 'nope' })).status, 400);
        assert.equal((await post({ event: 'offer_clicked', props: { where: 'card' } })).status, 204);
        assert.deepEqual(seen, ['offer_clicked']);
    } finally { await srv.close(); }
});

test('checkout: all-free keeps checkout closed unless feature=autopilot AND the gate is on; all-free off is unchanged', () => {
    assert.deepEqual(checkoutDecision({ allFree: true, feature: undefined, env: GATE }), { open: false });
    assert.deepEqual(checkoutDecision({ allFree: true, feature: 'autopilot', env: { AUTOPILOT_ENABLED: 'true' } }), { open: false });
    assert.deepEqual(checkoutDecision({ allFree: true, feature: 'autopilot', env: GATE }), { open: true, autopilot: true });
    assert.deepEqual(checkoutDecision({ allFree: false, feature: undefined, env: {} }), { open: true, autopilot: false });
});
