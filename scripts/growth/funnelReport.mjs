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

/** The PostgREST address for reading one view. The view name is validated; the key never appears here. */
export function viewUrl(baseUrl, view) {
  assertIdentifier(view, '--view');
  const base = String(baseUrl ?? '').replace(/\/+$/, '');
  if (!/^https:\/\/|^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(base)) throw new Error('SUPABASE_URL must be an https address');
  return `${base}/rest/v1/${view}?select=*&limit=10000`;
}
