#!/usr/bin/env node
// Prints the VibeBuild funnel by language, country or locale from the backend's SQL views (read-only; changes nothing).
//
// The view names are NOT built in: they come from the backend growth-signals work (its README names them), so pass them in.
//
//   node scripts/growth/funnel-by-dimension.mjs --by language \
//        --view <view name> --group-col <column that holds the language> --steps <col1,col2,col3>
//
//   --by         label for the table only: language | country | locale (anything)
//   --view       the view to read (also: env FUNNEL_VIEW_<BY>, for example FUNNEL_VIEW_LANGUAGE)
//   --group-col  the column to group by (default: the --by value)
//   --steps      funnel columns in order, first = entry (for example signups,first_project,first_build)
//   --min-n      groups whose first step is below this are flagged "not conclusive" (default 30)
//   --json | --csv   machine output instead of the table
//   --input FILE a JSON array of rows instead of reading the view (for example the output of
//                psql -At -c "select json_agg(t) from <view> t"); no key needed
//
// Reading a view needs SUPABASE_URL and a read key in SUPABASE_READ_KEY (a read-only database role, never the owner key). The key is
// sent only as a request header and is never printed. Counts are users/projects as the view defines them: read the view's own
// definition for whether internal accounts are excluded.
import { readFileSync } from 'node:fs';
import { parseArgs } from 'node:util';
import { assertIdentifier, buildFunnel, formatTable, parseSteps, toCsv, viewUrl } from './funnelReport.mjs';

async function main() {
  const { values } = parseArgs({
    options: {
      by: { type: 'string' }, view: { type: 'string' }, 'group-col': { type: 'string' }, steps: { type: 'string' },
      'min-n': { type: 'string' }, json: { type: 'boolean' }, csv: { type: 'boolean' }, input: { type: 'string' }, help: { type: 'boolean', short: 'h' },
    },
  });
  if (values.help || !values.by) {
    console.log(readFileSync(new URL(import.meta.url), 'utf8').split('\n').filter((l) => l.startsWith('//')).map((l) => l.slice(3)).join('\n'));
    process.exit(values.help ? 0 : 2);
  }
  const by = values.by;
  const groupCol = assertIdentifier(values['group-col'] ?? by, '--group-col');
  const steps = parseSteps(values.steps);
  const minN = values['min-n'] ? Number(values['min-n']) : 30;
  if (!Number.isFinite(minN) || minN < 0) throw new Error('--min-n must be a number');

  let rows;
  if (values.input) {
    rows = JSON.parse(readFileSync(values.input, 'utf8'));
  } else {
    const view = values.view ?? process.env[`FUNNEL_VIEW_${by.toUpperCase().replace(/[^A-Z0-9]/g, '_')}`];
    if (!view) throw new Error(`no view: pass --view or set FUNNEL_VIEW_${by.toUpperCase()} (names come from the backend growth-signals README)`);
    const key = process.env.SUPABASE_READ_KEY;
    if (!key) throw new Error('SUPABASE_READ_KEY is not set (a read-only key; it is never printed)');
    const res = await fetch(viewUrl(process.env.SUPABASE_URL, view), { headers: { apikey: key, Authorization: `Bearer ${key}` } });
    if (!res.ok) throw new Error(`reading ${view} failed: HTTP ${res.status}`);
    rows = await res.json();
  }
  if (!Array.isArray(rows)) throw new Error('the view did not return a list of rows');
  const missing = [groupCol, ...steps].filter((c) => rows.length && !(c in rows[0]));
  if (missing.length) throw new Error(`columns not in the view: ${missing.join(', ')} (it has: ${Object.keys(rows[0]).join(', ')})`);

  const report = buildFunnel(rows, { groupCol, steps, minN });
  if (values.json) console.log(JSON.stringify(report, null, 2));
  else if (values.csv) console.log(toCsv(report));
  else console.log(formatTable(report, { by, minN }));
}

main().catch((e) => { console.error(`error: ${e.message}`); process.exit(1); });
