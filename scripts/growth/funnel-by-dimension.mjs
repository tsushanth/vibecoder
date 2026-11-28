#!/usr/bin/env node
// Prints the VibeBuild funnel by country, locale, language, prompt language or platform from the backend growth view
// (vb_growth_funnel_by_segment, see docs/growth/README.md). Read-only; changes nothing.
//
//   node scripts/growth/funnel-by-dimension.mjs --dimension locale_lang --input funnel.json
//   node scripts/growth/funnel-by-dimension.mjs --dimension country --psql
//
//   --dimension  required: country | locale | locale_lang | locale_region | prompt_lang | prompt_script | platform
//                (the view has one row per dimension and segment; one dimension is read at a time, never mixed)
//   --input FILE a JSON array of the view's rows, exported by whoever owns the database (for example in the Supabase SQL editor:
//                select json_agg(t) from vb_growth_funnel_by_segment t). Needs no credentials.
//   --psql       read the view with the local `psql`, which takes its connection from the standard PG* environment variables
//                (PGHOST, PGUSER, PGPASSWORD, PGDATABASE, ...) of YOUR shell. Run it as the database owner (the views are not readable by
//                the anon or authenticated roles, and there is no read-only role for them).
//   --view       view name (default vb_growth_funnel_by_segment); --dimension-col / --segment-col name its columns (dimension, segment)
//   --steps      funnel columns in order (default signups,created_project,built_ready,second_project,second_day)
//   --min-n      segments whose first step is below this are flagged "not conclusive" (default 30)
//   --json | --csv   machine output instead of the table
//
// This script never accepts a key, password or connection string as an argument and never prints one. Do not paste a key into a
// shell for it: use --input with an export, or your own PG* variables. The views leave out internal accounts (users.is_internal).
import { readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { parseArgs } from 'node:util';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { assertDimension, assertIdentifier, buildFunnel, buildSql, DEFAULT_STEPS, DEFAULT_VIEW, filterDimension, formatTable, parseSteps, toCsv } from './funnelReport.mjs';

export function readViaPsql(sql, exec = execFileSync) {
  // No shell, and the connection comes only from the PG* variables already in the environment: nothing secret is on the command line.
  const out = exec('psql', ['-X', '-A', '-t', '-v', 'ON_ERROR_STOP=1', '-c', sql], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  return JSON.parse(String(out).trim() || '[]');
}

async function main() {
  const { values } = parseArgs({
    options: {
      dimension: { type: 'string' }, view: { type: 'string' }, 'dimension-col': { type: 'string' }, 'segment-col': { type: 'string' }, steps: { type: 'string' },
      'min-n': { type: 'string' }, json: { type: 'boolean' }, csv: { type: 'boolean' }, input: { type: 'string' }, psql: { type: 'boolean' }, help: { type: 'boolean', short: 'h' },
    },
  });
  if (values.help || !values.dimension) {
    console.log(readFileSync(new URL(import.meta.url), 'utf8').split('\n').filter((l) => l.startsWith('//')).map((l) => l.slice(3)).join('\n'));
    process.exit(values.help ? 0 : 2);
  }
  const dimension = assertDimension(values.dimension);
  const view = assertIdentifier(values.view ?? DEFAULT_VIEW, '--view');
  const dimensionCol = assertIdentifier(values['dimension-col'] ?? 'dimension', '--dimension-col');
  const segmentCol = assertIdentifier(values['segment-col'] ?? 'segment', '--segment-col');
  const steps = values.steps ? parseSteps(values.steps) : DEFAULT_STEPS;
  const minN = values['min-n'] ? Number(values['min-n']) : 30;
  if (!Number.isFinite(minN) || minN < 0) throw new Error('--min-n must be a number');
  if (Boolean(values.input) === Boolean(values.psql)) throw new Error('pass exactly one of --input FILE or --psql');

  const rows = values.input ? JSON.parse(readFileSync(values.input, 'utf8')) : readViaPsql(buildSql(view, dimension, dimensionCol));
  if (!Array.isArray(rows)) throw new Error('expected a JSON array of rows');
  const mine = filterDimension(rows, { dimension, dimensionCol });
  if (rows.length && !mine.length) throw new Error(`no rows for dimension "${dimension}" in the input`);
  const missing = [segmentCol, ...steps].filter((c) => mine.length && !(c in mine[0]));
  if (missing.length) throw new Error(`columns not in the view: ${missing.join(', ')} (it has: ${Object.keys(mine[0]).join(', ')})`);

  const report = buildFunnel(mine, { groupCol: segmentCol, steps, minN });
  if (values.json) console.log(JSON.stringify({ dimension, ...report }, null, 2));
  else if (values.csv) console.log(toCsv(report));
  else console.log(formatTable(report, { by: dimension, minN }));
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  main().catch((e) => { console.error(`error: ${e.message}`); process.exit(1); });
}
