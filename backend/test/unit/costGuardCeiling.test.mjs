// Answer 87 (2026-12-16): the ceiling scales with active creators, the guard fails open, refusals are translated.
import '../helpers/env.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
const { costConfig, dailyCeilingUsd, createActiveCreators, supabaseActiveCreatorsLoader, createCostGuard, MemorySpendStore, sendRefusal, FLOOR_CEILING_USD, MAX_CEILING_DEFAULT_USD } = await import('../../lib/costGuard.js');
const { refusalLang, fromAcceptLanguage, langFromRequest, refusalText, createUserLangLookup, REFUSAL_LANGS } = await import('../../lib/refusalI18n.js');

const clock = (t = Date.UTC(2026, 11, 16, 12)) => ({ now: () => t, advance: (ms) => { t += ms; } });
const fixedCount = (n) => ({ get: () => n, state: () => ({ count: n, at: null, error: null }) });

test('ceiling = max($10, $0.50 x active creators), capped at $150 by default', () => {
    const c = costConfig({});
    assert.equal(FLOOR_CEILING_USD, 10); assert.equal(MAX_CEILING_DEFAULT_USD, 150);
    assert.equal(dailyCeilingUsd(c, 0), 10);
    assert.equal(dailyCeilingUsd(c, 7), 10);
    assert.equal(dailyCeilingUsd(c, 20), 10);
    assert.equal(dailyCeilingUsd(c, 21), 10.5);
    assert.equal(dailyCeilingUsd(c, 120), 60);
    assert.equal(dailyCeilingUsd(c, 300), 150);
    assert.equal(dailyCeilingUsd(c, 5000), 150);
});

test('ceiling: an unknown count fails open to the hard maximum; the env can raise the maximum (to 500) and only LOWER the result', () => {
    assert.equal(dailyCeilingUsd(costConfig({}), null), 150);
    assert.equal(dailyCeilingUsd(costConfig({ VIBEBUILD_MAX_DAILY_BUDGET_USD: '40' }), 1000), 40);
    assert.equal(dailyCeilingUsd(costConfig({ VIBEBUILD_MAX_DAILY_BUDGET_USD: '99999' }), 5000), 500);
    assert.equal(dailyCeilingUsd(costConfig({ VIBEBUILD_MAX_DAILY_BUDGET_USD: '1' }), 0), 10); // never below the floor
    assert.equal(dailyCeilingUsd(costConfig({ VIBEBUILD_DAILY_BUDGET_USD: '3' }), 500), 3);
    assert.equal(dailyCeilingUsd(costConfig({ VIBEBUILD_DAILY_BUDGET_USD: '3' }), null), 3);
    assert.equal(dailyCeilingUsd(costConfig({ VIBEBUILD_DAILY_BUDGET_USD: '9999' }), 500), 150);
    assert.equal(dailyCeilingUsd(costConfig({ VIBEBUILD_DAILY_BUDGET_USD: 'lots' }), 40), 20);
    assert.equal(dailyCeilingUsd(costConfig({ COST_PER_CREATOR_USD: '1' }), 40), 40);
});

test('the guard books against the scaled ceiling', async () => {
    const env = { VIBEBUILD_PRICE_GENERATE_USD: '1', COST_ESTABLISHED_RESERVE: '0', COST_NEW_RESERVE: '0' };
    const small = createCostGuard({ env, store: new MemorySpendStore(), activeCreators: fixedCount(2), log: () => {}, report: () => {} });
    let ok = 0; for (let i = 0; i < 15; i++) if ((await small.book('generate', { established: true })).ok) ok += 1;
    assert.equal(ok, 10); // $10 floor
    const busy = createCostGuard({ env, store: new MemorySpendStore(), activeCreators: fixedCount(60), log: () => {}, report: () => {} });
    ok = 0; for (let i = 0; i < 40; i++) if ((await busy.book('generate', { established: true })).ok) ok += 1;
    assert.equal(ok, 30); // 60 x $0.50
    assert.equal(busy.ceiling(), 30);
});

test('snapshot shows the ceiling, its rule and the count', async () => {
    const g = createCostGuard({ env: {}, store: new MemorySpendStore(), activeCreators: fixedCount(44), log: () => {}, report: () => {} });
    const s = await g.snapshot();
    assert.equal(s.ceilingUsd, 22); assert.equal(s.budgetMode, 'enforce');
    assert.deepEqual({ ...s.ceilingRule, count: undefined }, { floorUsd: 10, perCreatorUsd: 0.5, maxUsd: 150, lowerUsd: null, activeCreators24h: 44, count: undefined, failOpen: false });
    assert.equal(s.prices.generate, 0.011); assert.equal(s.monthlyBudgetUsd, 500);
    const rolled = createCostGuard({ env: { VIBEBUILD_BUDGET_FAIL_OPEN: 'true' }, store: new MemorySpendStore(), activeCreators: fixedCount(44), log: () => {}, report: () => {} });
    assert.equal((await rolled.snapshot()).ceilingRule.failOpen, true);
});

test('active creators: cached for the TTL, refreshed in the background, a failure keeps the last count and tells onFail', async () => {
    const c = clock(); let calls = 0; let fail = false; const fails = [];
    const ac = createActiveCreators({ load: async () => { calls += 1; if (fail) throw new Error('db down'); return 12; }, ttlMs: 600_000, now: c.now, log: () => {}, onFail: (e) => fails.push(e) });
    assert.equal(ac.get(), null); // first call starts the read, never waits
    await ac.refresh(); await new Promise((r) => setImmediate(r));
    assert.equal(ac.get(), 12); assert.equal(calls, 1);
    c.advance(60_000); ac.get(); assert.equal(calls, 1); // cached
    c.advance(600_000); fail = true; ac.get(); await new Promise((r) => setImmediate(r)); await new Promise((r) => setImmediate(r));
    assert.equal(ac.get(), 12); assert.deepEqual(fails, ['db down']);
    assert.equal(ac.state().error, 'db down');
});

test('active creators loader: distinct user ids over pages, errors throw', async () => {
    const rows = [...Array.from({ length: 1000 }, (_, i) => ({ user_id: `u${i % 7}` })), { user_id: 'u99' }, { user_id: null }];
    const client = (fail = false) => ({ from: () => { const q = { select: () => q, in: () => q, gte: () => q, order: () => q, range: (a, b) => Promise.resolve(fail ? { error: { code: 'X' } } : { data: rows.slice(a, b + 1) }) }; return q; } });
    assert.equal(await supabaseActiveCreatorsLoader(client())(), 8);
    await assert.rejects(supabaseActiveCreatorsLoader(client(true))(), /count failed/);
});

test('refusal language: request first (body, header, Accept-Language), aliases and Chinese variants', () => {
    assert.equal(refusalLang('pt-BR'), 'pt'); assert.equal(refusalLang('in'), 'id'); assert.equal(refusalLang('zh-Hant-TW'), 'zh-TW'); assert.equal(refusalLang('xx'), null);
    assert.equal(fromAcceptLanguage('xx;q=1, de-DE;q=0.8, fr;q=0.9'), 'fr');
    assert.equal(langFromRequest({ body: { language: 'ko' }, headers: { 'accept-language': 'de' } }), 'ko');
    assert.equal(langFromRequest({ headers: { 'x-app-language': 'ja' } }), 'ja');
    assert.equal(langFromRequest({ headers: { 'accept-language': 'es-419,es;q=0.9' } }), 'es');
    assert.equal(langFromRequest({ headers: {} }), null);
    assert.equal(langFromRequest(null), null);
});

test('refusal text: every language has every message; English keeps the guard sentence', () => {
    assert.ok(REFUSAL_LANGS.length >= 74, String(REFUSAL_LANGS.length));
    for (const lang of REFUSAL_LANGS.filter((l) => l !== 'en')) {
        for (const d of ['daily_capacity', 'user_hourly', 'user_daily', 'ip_limit', 'paused', 'budget_unavailable']) assert.ok(refusalText(d, lang), `${lang} ${d}`);
    }
    assert.equal(refusalText('daily_capacity', 'en'), null);
    assert.equal(refusalText('daily_capacity', null), null);
    assert.match(refusalText('daily_capacity', 'es'), /más tarde/);
});

test('a capacity refusal is translated from the person\'s last app language when the request names none; English otherwise', async () => {
    const env = { VIBEBUILD_DAILY_BUDGET_USD: '0.011', COST_NEW_RESERVE: '0' };
    const lookup = { get: async (id) => (id === 'u-ko' ? 'ko' : null) };
    const g = createCostGuard({ env, store: new MemorySpendStore(), langLookup: lookup, log: () => {}, report: () => {} });
    assert.ok((await g.book('generate', { established: true })).ok);
    const r = await g.book('generate', { established: true, userId: 'u-ko', req: { headers: {} } });
    assert.equal(r.ok, false); assert.equal(r.status, 429); assert.equal(r.lang, 'ko'); assert.equal(r.retryAfter, 1800);
    const sent = {}; const res = { req: { headers: {} }, set: (k, v) => { sent[k] = v; }, status: (s) => { sent.status = s; return { json: (b) => { sent.body = b; return b; } }; } };
    sendRefusal(res, r);
    assert.equal(sent.status, 429); assert.equal(sent.body.code, 'daily_capacity'); assert.match(sent.body.error, /나중에 다시/); assert.equal(sent['Retry-After'], '1800');
    const en = await g.book('generate', { established: true, userId: 'u-unknown', req: { headers: {} } });
    sendRefusal(res, en);
    assert.equal(sent.body.error, 'Building is very busy right now. Please try again later.');
    const web = await g.book('generate', { established: true, req: { headers: { 'accept-language': 'fr-FR' } } });
    sendRefusal(res, web);
    assert.match(sent.body.error, /réessayer plus tard/);
});

test('sendRefusal translates the per-person refusals from the request language too', () => {
    const sent = {}; const res = { req: { headers: { 'accept-language': 'de' } }, set: () => {}, status: (s) => { sent.status = s; return { json: (b) => { sent.body = b; return b; } }; } };
    sendRefusal(res, { ok: false, decision: 'user_hourly', status: 429, body: { error: 'You are doing that too often. Please try again in a while.', code: 'user_hourly' } });
    assert.match(sent.body.error, /später/); assert.equal(sent.body.code, 'user_hourly');
});

test('user language lookup: cached, never slower than the timeout, a failure is not cached', async () => {
    let calls = 0; let mode = 'ok';
    const client = { from: () => { const q = { select: () => q, eq: () => q, not: () => q, gte: () => q, order: () => q, limit: () => { calls += 1; return mode === 'slow' ? new Promise(() => {}) : Promise.resolve(mode === 'err' ? { error: { code: 'X' } } : { data: [{ props: { lang: 'pt-BR' } }] }); } }; return q; } };
    const l = createUserLangLookup({ client, timeoutMs: 30 });
    mode = 'err'; assert.equal(await l.get('u1'), null);
    mode = 'slow'; const t0 = Date.now(); assert.equal(await l.get('u1'), null); assert.ok(Date.now() - t0 < 500);
    mode = 'ok'; assert.equal(await l.get('u1'), 'pt'); assert.equal(await l.get('u1'), 'pt');
    assert.equal(calls, 3); assert.equal(l.peek('u1'), 'pt');
    assert.equal(await createUserLangLookup({ client: null }).get('u1'), null);
});

test('refusalStrings.json matches the Android strings (re-run scripts/gen-refusal-strings.mjs after they change)', async (t) => {
    const gen = await import('../../scripts/gen-refusal-strings.mjs');
    const { RES_DIR } = await import('../../scripts/gen-next-step-strings.mjs');
    if (!fs.existsSync(RES_DIR)) { t.skip('no android folder here'); return; }
    assert.equal(fs.readFileSync(gen.OUT, 'utf8'), `${JSON.stringify(gen.build(), null, 1)}\n`);
});

test('the free per-person limits are unchanged: 30 builds a day, 50 changes per project', async () => {
    const { fairUseConfig } = await import('../../lib/allFree.js');
    const c = fairUseConfig({});
    assert.equal(c.dailyGenerations, 30); assert.equal(c.tweaksPerProject, 50);
});
