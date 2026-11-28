// Pure helpers for scripts/growth/funnel-by-dimension.mjs: turn rows of a backend funnel view into a per-group funnel table.
// No network and no environment here, so it is fully unit-tested (funnelReport.test.mjs).

const IDENT = /^[A-Za-z_][A-Za-z0-9_]*$/;

/** A SQL view / column name that is safe to put in a URL path or query: letters, digits, underscore, optionally schema-qualified is NOT allowed. */
export function assertIdentifier(name, what) {
  if (typeof name !== 'string' || !IDENT.test(name) || name.length > 63) throw new Error(`${what} must be a plain identifier (letters, digits, underscore), got ${JSON.stringify(name)}`);
  return name;
}

export function parseSteps(text) {
  const steps = String(text ?? '').split(',').map((s) => s.trim()).filter(Boolean);
  if (steps.length < 2) throw new Error('--steps needs at least two column names, in funnel order (for example signups,first_project,first_build)');
  return steps.map((s) => assertIdentifier(s, 'a step column'));
}

const num = (v) => {
  const n = typeof v === 'string' ? Number(v) : v;
  return Number.isFinite(n) ? n : 0;
};
const pct = (a, b) => (b > 0 ? Math.round((a / b) * 1000) / 10 : null);

/**
 * Rows of the view -> funnel per group. Rows with the same group value are summed (a view may be per day or per cohort). A missing or
 * empty group value becomes "(unknown)" so it is visible rather than dropped.
 */
export function buildFunnel(rows, { groupCol, steps, minN = 30 }) {
  const byGroup = new Map();
  for (const r of rows ?? []) {
    const raw = r?.[groupCol];
    const key = raw === null || raw === undefined || String(raw).trim() === '' ? '(unknown)' : String(raw);
    const g = byGroup.get(key) ?? { group: key, counts: Object.fromEntries(steps.map((s) => [s, 0])) };
    for (const s of steps) g.counts[s] += num(r?.[s]);
    byGroup.set(key, g);
  }
  const list = [...byGroup.values()].map((g) => decorate(g.group, g.counts, steps, minN));
  list.sort((a, b) => b.counts[steps[0]] - a.counts[steps[0]] || a.group.localeCompare(b.group));
  const totals = Object.fromEntries(steps.map((s) => [s, list.reduce((t, g) => t + g.counts[s], 0)]));
  return { steps, groups: list, total: decorate('(all)', totals, steps, minN) };
}

function decorate(group, counts, steps, minN) {
  const first = counts[steps[0]];
  return {
    group,
    counts,
    // conversion of each step from the one before it, and from the first step
    stepPct: Object.fromEntries(steps.slice(1).map((s, i) => [s, pct(counts[s], counts[steps[i]])])),
    fromFirstPct: Object.fromEntries(steps.slice(1).map((s) => [s, pct(counts[s], first)])),
    smallN: first < minN,
  };
}

export function formatTable(report, { by, minN = 30 } = {}) {
  const { steps } = report;
  const header = [by ?? 'group', ...steps.flatMap((s, i) => (i === 0 ? [s] : [s, `${s} %prev`, `${s} %first`])), 'note'];
  const cell = (v) => (v === null ? '-' : String(v));
  const row = (g) => [
    g.group,
    ...steps.flatMap((s, i) => (i === 0 ? [g.counts[s]] : [g.counts[s], cell(g.stepPct[s]), cell(g.fromFirstPct[s])])),
    g.smallN ? `n<${minN}: not conclusive` : '',
  ].map(String);
  const rows = [header, ...report.groups.map(row), row(report.total)];
  const w = header.map((_, c) => Math.max(...rows.map((r) => r[c].length)));
  const line = (r) => r.map((v, c) => (c === 0 || c === r.length - 1 ? v.padEnd(w[c]) : v.padStart(w[c]))).join('  ').trimEnd();
  return [line(rows[0]), w.map((n) => '-'.repeat(n)).join('  '), ...rows.slice(1, -1).map(line), w.map((n) => '-'.repeat(n)).join('  '), line(rows[rows.length - 1])].join('\n');
}

export function toCsv(report) {
  const { steps } = report;
  const esc = (v) => (/[",\n]/.test(String(v)) ? `"${String(v).replace(/"/g, '""')}"` : String(v));
  const head = ['group', ...steps, ...steps.slice(1).map((s) => `${s}_pct_prev`), ...steps.slice(1).map((s) => `${s}_pct_first`), 'small_n'];
  const line = (g) => [g.group, ...steps.map((s) => g.counts[s]), ...steps.slice(1).map((s) => g.stepPct[s] ?? ''), ...steps.slice(1).map((s) => g.fromFirstPct[s] ?? ''), g.smallN].map(esc).join(',');
  return [head.join(','), ...report.groups.map(line), line(report.total)].join('\n');
}

/** The dimensions vb_growth_funnel_by_segment carries (one row per dimension and segment). */
export const DIMENSIONS = ['country', 'locale', 'locale_lang', 'locale_region', 'prompt_lang', 'prompt_script', 'platform'];

/** The view the backend growth work defines; the script can read another view of the same shape with --view. */
export const DEFAULT_VIEW = 'vb_growth_funnel_by_segment';
/** Funnel columns of that view, in order. */
export const DEFAULT_STEPS = ['signups', 'created_project', 'built_ready', 'second_project', 'second_day'];

export function assertDimension(dimension) {
  if (!DIMENSIONS.includes(dimension)) throw new Error(`--dimension must be one of: ${DIMENSIONS.join(', ')} (got ${JSON.stringify(dimension)})`);
  return dimension;
}

/**
 * Keeps the rows of one dimension. The view has one row per (dimension, segment) and every person is in exactly one segment of
 * each dimension, so rows of different dimensions must never be summed together (totals and shared names like "en" would double).
 * A view without the dimension column is refused rather than read as if it were one dimension.
 */
export function filterDimension(rows, { dimension, dimensionCol = 'dimension' }) {
  assertDimension(dimension);
  assertIdentifier(dimensionCol, '--dimension-col');
  if (rows.length && !(dimensionCol in rows[0])) throw new Error(`the view has no "${dimensionCol}" column, so one dimension cannot be selected`);
  return rows.filter((r) => r?.[dimensionCol] === dimension);
}

/** The SQL that reads one dimension of the view as a JSON array. Names are validated, so nothing from outside reaches the statement unchecked. */
export function buildSql(view, dimension, dimensionCol = 'dimension') {
  assertIdentifier(view, '--view');
  assertIdentifier(dimensionCol, '--dimension-col');
  assertDimension(dimension);
  return `select coalesce(json_agg(t), '[]'::json) from (select * from public.${view} where ${dimensionCol} = '${dimension}') t`;
}
