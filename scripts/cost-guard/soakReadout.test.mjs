import test from 'node:test';
import assert from 'node:assert/strict';
import { assertSelectOnly, buildSql, formatReport, parseGuardLogs, parseHours, summarize, psqlEnv } from './soakReadout.mjs';

const raw = (over = {}) => ({
  since: '2026-11-28T12:00:00Z',
  decisions: [
    { route: 'generate', cap: 'ip_limit', mode: 'report', rows: 4, decisions: 9, callers: 0, unattributed_rows: 4 },
    { route: 'tweak', cap: 'user_hourly', mode: 'report', rows: 2, decisions: 2, callers: 0, unattributed_rows: 2 },
    { route: '(none)', cap: 'daily_generations', mode: 'legacy', rows: 3, decisions: 3, callers: 2, unattributed_rows: 0 },
    { route: 'generate', cap: 'daily_capacity', mode: 'report', rows: 1, decisions: 1, callers: 0, unattributed_rows: 1 },
  ],
  by_client: [{ route: 'generate', cap: 'ip_limit', source: 'android', app_version: '2.7.5', decisions: 6 }, { route: 'generate', cap: 'ip_limit', source: 'web', app_version: null, decisions: 3 }],
  callers: { affected_report: 0, affected_enforced: 2, affected_any: 2 },
  active_builders: 20,
  budget: [
    { day: '2026-11-28', booked_micro: 800_000, calls: 8, by_kind: { generate: 700_000, tweak: 100_000 }, by_pool: { est: 600_000, new: 200_000 } },
    { day: '2026-11-29', booked_micro: 9_500_000, calls: 95, by_kind: { generate: 9_500_000 }, by_pool: { est: 1_000_000, new: 8_500_000 } },
  ],
  ...over,
});

test('parseHours: whole hours 1..720, default 24, anything else is refused', () => {
  assert.equal(parseHours(undefined), 24); assert.equal(parseHours('48'), 48); assert.equal(parseHours('720'), 720);
  for (const bad of ['0', '721', '-1', '1.5', 'x', '24; drop table app_events', '']) assert.throws(() => parseHours(bad), /hours/, bad);
});

test('the SQL is one SELECT: it passes the read-only check and has no write keyword', () => {
  const sql = buildSql(24);
  assert.doesNotThrow(() => assertSelectOnly(sql));
  assert.match(sql, /make_interval\(hours => 24\)/);
  assert.match(buildSql(168), /make_interval\(hours => 168\)/);
});

test('the SQL never returns an identifier: user_id appears only inside counts and null checks', () => {
  const sql = buildSql(24);
  const uses = sql.match(/[^\n]*user_id[^\n]*/g) ?? [];
  assert.ok(uses.length >= 3);
  for (const line of uses) assert.match(line, /count\((distinct )?[a-z.]*user_id\)|user_id is (not )?null/i, line);
  assert.doesNotMatch(sql, /select\s+[^;]*\buser_id\b\s*,/i);
  assert.doesNotMatch(sql, /anon_id|\bemail\b|\bip\b/i);
});

test('assertSelectOnly refuses anything that could write, and multiple statements', () => {
  for (const bad of [
    'delete from app_events', 'update app_events set event = 1', 'insert into app_events values (1)', 'drop table app_events', 'truncate app_events',
    'select 1; delete from app_events', 'with x as (delete from app_events returning *) select * from x', 'select 1 into new_table', 'copy app_events to stdout',
    'create table t as select 1', 'grant all on app_events to public', 'alter table app_events add column z int', 'call something()', 'do $$ begin end $$', 'set role postgres', 'select pg_sleep(1); select 1',
  ]) assert.throws(() => assertSelectOnly(bad), /read-only|select/i, bad);
  assert.doesNotThrow(() => assertSelectOnly("select 'delete me' as note"));          // a word inside a string literal is not a statement
  assert.doesNotThrow(() => assertSelectOnly('select 1;'));
});

test('psqlEnv asks the server for a read-only session, keeping whatever options the shell already had', () => {
  assert.match(psqlEnv({}).PGOPTIONS, /default_transaction_read_only=on/);
  const e = psqlEnv({ PGOPTIONS: '-c statement_timeout=5000', PGHOST: 'h' });
  assert.match(e.PGOPTIONS, /statement_timeout=5000/); assert.match(e.PGOPTIONS, /default_transaction_read_only=on/); assert.equal(e.PGHOST, 'h');
});

test('summarize: decisions by route and cap, split by mode, with the number of decisions each row stands for', () => {
  const r = summarize(raw(), { hours: 24, ceilingUsd: 10 });
  assert.equal(r.windowHours, 24);
  const g = r.decisions.find((d) => d.route === 'generate' && d.cap === 'ip_limit');
  assert.deepEqual({ mode: g.mode, rows: g.rows, decisions: g.decisions }, { mode: 'report', rows: 4, decisions: 9 });
  assert.equal(r.totals.report, 12); assert.equal(r.totals.legacy, 3);
  assert.equal(r.decisions[0].decisions, 9, 'largest first');
});

test('summarize: distinct callers are only the ones the rows name, and the unnamed rows are counted, not hidden', () => {
  const r = summarize(raw(), { hours: 24, ceilingUsd: 10 });
  assert.equal(r.callers.affectedAny, 2); assert.equal(r.callers.activeBuilders, 20); assert.equal(r.callers.affectedShareOfBuilders, 10);
  assert.equal(r.callers.unattributedRows, 7);
  assert.equal(r.callers.guardRowsNameNobody, true);
  const none = summarize(raw({ callers: { affected_report: 0, affected_enforced: 0, affected_any: 0 }, active_builders: 0 }), { hours: 24, ceilingUsd: 10 });
  assert.equal(none.callers.affectedShareOfBuilders, null);
});

test('summarize: daily budget booked against the ceiling, per day, with pool shares of their own caps', () => {
  const r = summarize(raw(), { hours: 24, ceilingUsd: 10 });
  assert.equal(r.budget.days.length, 2);
  const d2 = r.budget.days[1];
  assert.equal(d2.bookedUsd, 9.5); assert.equal(d2.pctOfCeiling, 95); assert.equal(d2.calls, 95);
  assert.equal(d2.pools.new.bookedUsd, 8.5);
  assert.equal(d2.pools.new.capUsd, 6.5); assert.equal(d2.pools.new.pctOfCap, 130.8);
  assert.equal(d2.pools.est.capUsd, 8);
  assert.equal(r.budget.peakPct, 95); assert.equal(r.budget.daysOver80Pct, 1); assert.equal(r.budget.daysOverCeiling, 0);
  assert.equal(r.budget.ceilingUsd, 10);
  const over = summarize(raw({ budget: [{ day: '2026-11-29', booked_micro: 10_100_000, calls: 101, by_kind: {}, by_pool: {} }] }), { hours: 24, ceilingUsd: 10 });
  assert.equal(over.budget.daysOverCeiling, 1);
});

test('summarize: tolerates empty or missing sections and malformed numbers', () => {
  const r = summarize({ since: null, decisions: null, budget: [{ day: 'd', booked_micro: 'x', calls: null, by_kind: null, by_pool: null }] }, { hours: 6, ceilingUsd: 10 });
  assert.deepEqual(r.decisions, []); assert.equal(r.budget.days[0].bookedUsd, 0);
  assert.throws(() => summarize(null, { hours: 1, ceilingUsd: 10 }), /result/);
});

test('summarize: the client breakdown keeps source and app version, never anything more', () => {
  const r = summarize(raw(), { hours: 24, ceilingUsd: 10 });
  assert.deepEqual(r.clients[0], { route: 'generate', cap: 'ip_limit', source: 'android', appVersion: '2.7.5', decisions: 6 });
  assert.equal(r.clients[1].appVersion, '(none)');
});

const LOGS = [
  '2026-11-29T10:00:00Z app[a1] [cost-guard] ip-check chosen=1a2b3c4d fly_client_ip=1a2b3c4d req_ip=0badf00d xff_hops=1 fly_app=yes',
  '2026-11-29T10:01:00Z app[a1] [cost-guard] ip-check chosen=5e6f7a8b fly_client_ip=5e6f7a8b req_ip=0badf00d xff_hops=1 fly_app=yes',
  '2026-11-29T10:02:00Z app[a1] [cost-guard] ip-check chosen=1a2b3c4d fly_client_ip=none req_ip=1a2b3c4d xff_hops=0 fly_app=yes',
  '2026-11-29T10:03:00Z app[a2] [cost-guard] ip-check chosen=deadbeef fly_client_ip=cafef00d req_ip=0badf00d xff_hops=2 fly_app=yes',
  '2026-11-29T10:00:00Z app[a1] [cost-guard] callers kind=generate app_version=2.7.5 proved=3 tokenless=1 (since last line; totals 3/1)',
  '2026-11-29T10:05:00Z app[a1] [cost-guard] callers kind=generate app_version=2.7.5 proved=2 tokenless=0 (since last line; totals 5/1)',
  '2026-11-29T10:05:00Z app[a2] [cost-guard] callers kind=generate app_version=2.7.5 proved=1 tokenless=4 (since last line; totals 1/4)',
  '2026-11-29T10:05:00Z app[a2] [cost-guard] callers kind=tweak app_version=none proved=0 tokenless=2 (since last line; totals 0/2)',
  'unrelated line',
].join('\n');

test('parseGuardLogs: ip-check lines say whether the chosen address is the proxy-reported one, and how many distinct callers were seen; no address is kept', () => {
  const l = parseGuardLogs(LOGS);
  assert.deepEqual(l.ipCheck, { lines: 4, chosenEqualsFlyClientIp: 2, chosenDiffersFromFlyClientIp: 1, noFlyClientIp: 1, distinctChosen: 3 });
  assert.ok(!JSON.stringify(l).includes('1a2b3c4d'));
});

test('parseGuardLogs: callers lines are summed across machines by route and app version', () => {
  const l = parseGuardLogs(LOGS);
  assert.deepEqual(l.callers.find((c) => c.kind === 'generate'), { kind: 'generate', appVersion: '2.7.5', proved: 6, tokenless: 5, tokenlessPct: 45.5 });
  assert.deepEqual(l.callers.find((c) => c.kind === 'tweak'), { kind: 'tweak', appVersion: 'none', proved: 0, tokenless: 2, tokenlessPct: 100 });
});

test('parseGuardLogs: no matching lines is a clear "none seen", not zeros that look like a pass', () => {
  const l = parseGuardLogs('nothing here');
  assert.equal(l.ipCheck, null); assert.deepEqual(l.callers, []);
});

test('formatReport: plain text with the sections and an explicit list of what could not be measured; no identifiers', () => {
  const report = summarize(raw(), { hours: 24, ceilingUsd: 10 });
  const text = formatReport({ ...report, logs: parseGuardLogs(LOGS) });
  for (const h of ['Decisions', 'Callers', 'Daily budget', 'Clients', 'Log lines', 'Not measured']) assert.match(text, new RegExp(h));
  assert.match(text, /generate\s+ip_limit\s+report/);
  assert.match(text, /95(\.0)?%/);
  const noLogs = formatReport(report);
  assert.match(noLogs, /ip-check/); assert.match(noLogs, /no log file given/i);
  assert.doesNotMatch(text, /user-|@|[0-9a-f]{8}-[0-9a-f]{4}/);
});

test('the command line: --print-sql prints the one SELECT; --input reads a saved result; no mode is an error', async () => {
  const { execFileSync, spawnSync } = await import('node:child_process');
  const { writeFileSync, mkdtempSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const cli = new URL('./soak-readout.mjs', import.meta.url).pathname;
  const sql = execFileSync('node', [cli, '--print-sql', '--hours', '6'], { encoding: 'utf8' });
  assert.match(sql, /make_interval\(hours => 6\)/); assertSelectOnly(sql);
  const dir = mkdtempSync(join(tmpdir(), 'soak-'));
  const file = join(dir, 'r.json');
  writeFileSync(file, JSON.stringify({ report: raw() }));
  const text = execFileSync('node', [cli, '--input', file, '--hours', '24'], { encoding: 'utf8' });
  assert.match(text, /Daily budget/); assert.match(text, /95(\.0)?%/);
  const logs = join(dir, 'l.txt'); writeFileSync(logs, LOGS);
  assert.match(execFileSync('node', [cli, '--input', file, '--logs', logs, '--json'], { encoding: 'utf8' }), /"distinctChosen": 3/);
  assert.notEqual(spawnSync('node', [cli], { encoding: 'utf8' }).status, 0);
  assert.notEqual(spawnSync('node', [cli, '--input', file, '--hours', '9999'], { encoding: 'utf8' }).status, 0);
  assert.notEqual(spawnSync('node', [cli, '--input', file, '--ceiling-usd', '50'], { encoding: 'utf8' }).status, 0);
});

test('readViaPsql refuses a non-SELECT before running anything, and runs psql with a read-only session and no shell', async () => {
  const { readViaPsql } = await import('./soak-readout.mjs');
  let ran = 0;
  assert.throws(() => readViaPsql('delete from app_events', () => { ran++; return '{}'; }), /read-only/);
  assert.equal(ran, 0);
  let seen;
  const out = readViaPsql(buildSql(24), (cmd, args, opts) => { seen = { cmd, args, opts }; return '{"report":{"decisions":[]}}\n'; }, { PGHOST: 'h' });
  assert.equal(seen.cmd, 'psql'); assert.ok(seen.args.includes('ON_ERROR_STOP=1')); assert.equal(seen.opts.shell, undefined);
  assert.match(seen.opts.env.PGOPTIONS, /default_transaction_read_only=on/);
  assert.deepEqual(out, { report: { decisions: [] } });
  assert.ok(!seen.args.join(' ').includes('PGPASSWORD'));
});
