#!/usr/bin/env node
// Read-only summary of what the cost guard did in REPORT mode, so the enforce decision can be made from numbers.
//
//   node scripts/cost-guard/soak-readout.mjs --psql --hours 24 [--logs fly-logs.txt]
//   node scripts/cost-guard/soak-readout.mjs --input result.json --hours 24
//   node scripts/cost-guard/soak-readout.mjs --print-sql --hours 24        (prints the one SELECT, to run in the SQL editor)
//
//   --hours N        window, whole hours 1..720 (default 24)
//   --psql           run the query with the local `psql`, using the PG* variables of YOUR shell. The session is made read-only by the
//                    server (default_transaction_read_only=on) and the SQL is refused here unless it is a single SELECT.
//   --input FILE     the query's one-row result as JSON (for example: run --print-sql in the SQL editor and save the `report` value).
//                    Needs no credentials.
//   --logs FILE      optional text from `flyctl logs -a <app>`: adds the ip-check and callers lines (counts only, no address is kept).
//   --ceiling-usd X  the daily ceiling to compare with (default: the code constant, 10). Pass it if VIBEBUILD_DAILY_BUDGET_USD lowered it.
//   --json           machine output instead of text
//
// The query returns aggregates only: no user id, address, token or prompt is selected, so none can be printed. The script never accepts a
// key, password or connection string as an argument and never prints one.
import { readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { parseArgs } from 'node:util';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { HARD_CEILING_USD } from '../../backend/lib/costGuard.js';
import { assertSelectOnly, buildSql, formatReport, parseGuardLogs, parseHours, psqlEnv, summarize } from './soakReadout.mjs';

export function readViaPsql(sql, exec = execFileSync, env = process.env) {
  assertSelectOnly(sql);
  // No shell; the connection comes only from the PG* variables already in the environment; the session is read-only on the server side.
  const out = exec('psql', ['-X', '-A', '-t', '-v', 'ON_ERROR_STOP=1', '-c', sql], { encoding: 'utf8', maxBuffer: 16 * 1024 * 1024, env: psqlEnv(env) });
  return JSON.parse(String(out).trim());
}

async function main() {
  const { values } = parseArgs({
    options: { hours: { type: 'string' }, psql: { type: 'boolean' }, input: { type: 'string' }, logs: { type: 'string' }, 'ceiling-usd': { type: 'string' }, json: { type: 'boolean' }, 'print-sql': { type: 'boolean' }, help: { type: 'boolean', short: 'h' } },
  });
  if (values.help) {
    console.log(readFileSync(new URL(import.meta.url), 'utf8').split('\n').filter((l) => l.startsWith('//')).map((l) => l.slice(3)).join('\n'));
    return;
  }
  const hours = parseHours(values.hours);
  const sql = assertSelectOnly(buildSql(hours));
  if (values['print-sql']) { console.log(sql); return; }
  if (Boolean(values.input) === Boolean(values.psql)) throw new Error('pass exactly one of --psql, --input FILE or --print-sql');
  const ceilingUsd = values['ceiling-usd'] === undefined ? HARD_CEILING_USD : Number(values['ceiling-usd']);
  if (!Number.isFinite(ceilingUsd) || ceilingUsd <= 0 || ceilingUsd > HARD_CEILING_USD) throw new Error(`--ceiling-usd must be a number above 0 and at most ${HARD_CEILING_USD}`);

  let rawResult = values.input ? JSON.parse(readFileSync(values.input, 'utf8')) : readViaPsql(sql);
  if (Array.isArray(rawResult)) rawResult = rawResult[0];
  if (rawResult && typeof rawResult === 'object' && rawResult.report && typeof rawResult.report === 'object') rawResult = rawResult.report; // the query's column name
  const report = { ...summarize(rawResult, { hours, ceilingUsd }), logs: values.logs ? parseGuardLogs(readFileSync(values.logs, 'utf8')) : null };
  console.log(values.json ? JSON.stringify(report, null, 2) : formatReport(report));
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  main().catch((e) => { console.error(`error: ${e.message}`); process.exit(1); });
}
