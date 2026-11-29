import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { scratchDb, masterKey } from '../../store/test/helpers.mjs';
import { createPgStores } from '../../store/pg.js';
import { createVerifyStore } from '../pgStore.js';
import { hashAddress } from '../address.js';

// Real local Postgres (a throwaway database, like the other store tests); skipped when none is reachable. Never a production database.
let db, skip, store, MK;
before(async () => {
    db = await scratchDb(); if (db.unavailable) { skip = db.unavailable; return; }
    MK = masterKey();
    const stores = createPgStores({ pool: db.pool, masterKey: MK });
    for (const a of ['app-a', 'app-b']) await stores.upsertApp({ appId: a, enabled: true });
    store = createVerifyStore({ pool: db.pool });
});
after(async () => { if (db && !db.unavailable) await db.cleanup(); });
const t = (n, f) => test(n, async (c) => { if (skip) return c.skip(skip); await f(c); });
const row = (o = {}) => ({ appId: 'app-a', day: '2026-11-29', kind: 'verify_email', outcome: 'ok', billableUnits: 0, estCostMicros: 3900, verifierCalls: 1, searchCalls: 0, addressHash: null, ...o });

t('settings: a project with no row is locked (null); upsert sets and changes only the fields given; unknown apps write nothing', async () => {
    assert.equal(await store.getSettings('app-a'), null);
    assert.equal(await store.setSettings('app-a', { unlocked: true }), true);
    assert.deepEqual(await store.getSettings('app-a'), { declared: false, unlocked: true, overrides: {} });
    assert.equal(await store.setSettings('app-a', { overrides: { freeFindsPerMonth: 25 }, declared: true }), true);
    assert.deepEqual(await store.getSettings('app-a'), { declared: true, unlocked: true, overrides: { freeFindsPerMonth: 25 } });
    assert.equal(await store.setSettings('app-a', { unlocked: false }), true);
    assert.deepEqual(await store.getSettings('app-a'), { declared: true, unlocked: false, overrides: { freeFindsPerMonth: 25 } });
    assert.equal(await store.setSettings('no-such-app', { unlocked: true }), false);
    assert.equal(await store.getSettings('no-such-app'), null);
    assert.equal(await store.getSettings('app-b'), null);
});

t('ledger: one row per call with project, kind, outcome, billable units, cost estimate, day; the table has no column that could hold an address', async () => {
    const h = hashAddress(MK, 'info@example.com');
    await store.recordLedger(row({ addressHash: h })); await store.recordLedger(row({ kind: 'find', outcome: 'ok', billableUnits: 1, estCostMicros: 10_900, verifierCalls: 1, searchCalls: 1, addressHash: h }));
    await store.recordLedger(row({ kind: 'find', outcome: 'not_found', estCostMicros: 7000, verifierCalls: 0, searchCalls: 1 }));
    const sum = await store.ledgerSummary('app-a', { fromDay: '2026-11-29', toDay: '2026-11-29' });
    assert.deepEqual(sum, [{ kind: 'find', outcome: 'not_found', calls: 1, billableUnits: 0, estCostMicros: 7000 }, { kind: 'find', outcome: 'ok', calls: 1, billableUnits: 1, estCostMicros: 10_900 }, { kind: 'verify_email', outcome: 'ok', calls: 1, billableUnits: 0, estCostMicros: 3900 }]);
    assert.deepEqual(await store.ledgerSummary('app-b', { fromDay: '2026-11-01', toDay: '2026-11-30' }), []);
    assert.deepEqual(await store.ledgerSummary('app-a', { fromDay: '2026-11-30', toDay: '2026-12-30' }), []);
    const cols = (await db.pool.query("select column_name from information_schema.columns where table_schema='platform' and table_name in ('verify_ledger','verify_suppressions') order by 1")).rows.map((r) => r.column_name);
    assert.equal(cols.some((c) => /^(email|address|business|ip|url|name|text)$/.test(c)), false, cols.join(','));
});

t('ledger constraints: a billable unit exists only for a find that came back ok; outcomes and kinds are closed sets; hashes must be 64 hex', async () => {
    for (const bad of [row({ billableUnits: 1 }), row({ kind: 'find', outcome: 'risky', billableUnits: 1 }), row({ outcome: 'weird' }), row({ kind: 'send' }), row({ addressHash: 'abc' }), row({ estCostMicros: -1 }), row({ appId: 'no-such-app' })]) {
        await assert.rejects(() => store.recordLedger(bad), (e) => /^23/.test(e.code), JSON.stringify(bad));
    }
});

t('hasLedger: a project can only report addresses it checked, within the window', async () => {
    const h = hashAddress(MK, 'seen@example.com'); const other = hashAddress(MK, 'unseen@example.com');
    await store.recordLedger(row({ addressHash: h, day: '2026-10-20' }));
    assert.equal(await store.hasLedger({ appId: 'app-a', addressHash: h, sinceDay: '2026-09-01' }), true);
    assert.equal(await store.hasLedger({ appId: 'app-a', addressHash: h, sinceDay: '2026-11-01' }), false);
    assert.equal(await store.hasLedger({ appId: 'app-b', addressHash: h, sinceDay: '2026-09-01' }), false);
    assert.equal(await store.hasLedger({ appId: 'app-a', addressHash: other, sinceDay: '2026-09-01' }), false);
    assert.equal(await store.hasLedger({ appId: 'app-a', addressHash: null, sinceDay: '2026-09-01' }), false);
});

t('suppressions: idempotent, platform-wide, null-safe, closed reasons', async () => {
    const h = hashAddress(MK, 'bounce@example.com');
    assert.equal(await store.isSuppressed(h), false);
    await store.suppress({ addressHash: h, reason: 'bounced', appId: 'app-a' }); await store.suppress({ addressHash: h, reason: 'complained', appId: 'app-b' });
    assert.equal(await store.isSuppressed(h), true);
    const rows = (await db.pool.query('select reason, source_app_id from platform.verify_suppressions where address_hash = $1', [h])).rows;
    assert.deepEqual(rows, [{ reason: 'bounced', source_app_id: 'app-a' }], 'the first reason is kept');
    assert.equal(await store.isSuppressed(null), false); await store.suppress({ addressHash: null, reason: 'bounced' });
    await assert.rejects(() => store.suppress({ addressHash: hashAddress(MK, 'x@example.com'), reason: 'because' }), (e) => /^23/.test(e.code));
});

t('M-2: project suppressions are per project; the platform list is separate; both are keyed hashes', async () => {
    const h = hashAddress(MK, 'poison@example.com');
    await store.suppressForApp({ appId: 'app-b', addressHash: h, reason: 'bounced' }); await store.suppressForApp({ appId: 'app-b', addressHash: h, reason: 'complained' });
    assert.equal(await store.isSuppressedForApp({ appId: 'app-b', addressHash: h }), true);
    assert.equal(await store.isSuppressedForApp({ appId: 'app-a', addressHash: h }), false, 'another project is not affected');
    assert.equal(await store.isSuppressed(h), false, 'the platform list is untouched');
    assert.equal(await store.isSuppressedForApp({ appId: 'app-b', addressHash: null }), false); await store.suppressForApp({ appId: 'app-b', addressHash: null, reason: 'bounced' });
    await assert.rejects(() => store.suppressForApp({ appId: 'app-b', addressHash: hashAddress(MK, 'x@example.com'), reason: 'operator' }), (e) => /^23/.test(e.code));
});

t('S-9 retention: purge clears address hashes from ledger rows older than 90 days (counts stay) and expires project suppressions after 180', async () => {
    const old = hashAddress(MK, 'old@example.com'); const fresh = hashAddress(MK, 'fresh@example.com');
    await store.recordLedger(row({ addressHash: old, day: '2026-07-01' })); await store.recordLedger(row({ addressHash: fresh, day: '2026-11-20' }));
    await db.pool.query("insert into platform.verify_app_suppressions (app_id, address_hash, reason, created_at) values ('app-b', $1, 'bounced', '2026-03-01')", [old]);
    const r = await store.purge({ today: '2026-11-29' });
    assert.ok(r.ledgerHashesCleared >= 1 && r.projectSuppressionsDeleted >= 1, JSON.stringify(r));
    assert.equal((await db.pool.query('select count(*)::int n from platform.verify_ledger where address_hash = $1', [old])).rows[0].n, 0);
    assert.equal((await db.pool.query("select count(*)::int n from platform.verify_ledger where day = '2026-07-01'")).rows[0].n >= 1, true, 'the metering row itself stays');
    assert.equal((await db.pool.query('select count(*)::int n from platform.verify_ledger where address_hash = $1', [fresh])).rows[0].n, 1);
    assert.equal(await store.isSuppressedForApp({ appId: 'app-b', addressHash: old }), false);
    assert.deepEqual(await store.purge({ today: '2026-11-29' }), { ledgerHashesCleared: 0, projectSuppressionsDeleted: 0 }, 'idempotent');
});

t('row level security is on, only the proxy role is granted, and deleting an app removes its settings, ledger and project suppressions (the platform list stays)', async () => {
    const r = await db.pool.query("select relname, relrowsecurity from pg_class c join pg_namespace n on n.oid = c.relnamespace where n.nspname = 'platform' and relname like 'verify_%' and relkind = 'r' order by 1");
    assert.deepEqual(r.rows.map((x) => [x.relname, x.relrowsecurity]), [['verify_app_settings', true], ['verify_app_suppressions', true], ['verify_ledger', true], ['verify_suppressions', true]]);
    const g = await db.pool.query("select table_name, privilege_type from information_schema.role_table_grants where grantee = 'vibe_proxy' and table_schema = 'platform' and table_name like 'verify_%'");
    assert.ok(g.rows.length >= 16);
    await db.pool.query("delete from platform.apps where app_id = 'app-a'");
    assert.equal((await db.pool.query("select count(*)::int n from platform.verify_ledger where app_id = 'app-a'")).rows[0].n, 0);
    assert.equal((await db.pool.query("select count(*)::int n from platform.verify_app_settings where app_id = 'app-a'")).rows[0].n, 0);
    assert.ok((await db.pool.query('select count(*)::int n from platform.verify_suppressions')).rows[0].n >= 1);
});
