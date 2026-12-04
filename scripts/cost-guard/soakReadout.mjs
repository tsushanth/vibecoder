// Pure helpers for scripts/cost-guard/soak-readout.mjs: the SQL (one SELECT), the read-only guard, the summary and the text report.
// No network and no environment here, so it is fully unit-tested (soakReadout.test.mjs).
//
// What the report answers, from numbers: how many calls the cost guard refused (enforce) or WOULD have refused (report), by route and cap;
// how much of the daily budget was booked against the ceiling, with each pool against its own cap; and how many distinct people the rows name.
// The SQL returns aggregates only: no user id, address, token or prompt ever leaves the database, so none can be printed.
import { costConfig, HARD_CEILING_USD, USD_MICRO } from '../../backend/lib/costGuard.js';

export function parseHours(v) {
  if (v === undefined || v === null) return 24;
  const s = String(v).trim();
  if (!/^\d{1,3}$/.test(s)) throw new Error('--hours must be a whole number from 1 to 720');
  const n = Number(s);
  if (n < 1 || n > 720) throw new Error('--hours must be a whole number from 1 to 720');
  return n;
}

/** One SELECT that returns one JSON object. `hours` is validated first and is the only interpolated value. */
export function buildSql(hours) {
  const h = parseHours(hours);
  return `
with w as (select now() - make_interval(hours => ${h}) as since)
select json_build_object(
  'since', (select since from w),
  'decisions', (select coalesce(json_agg(t order by t.decisions desc), '[]'::json) from (
      select coalesce(e.props->>'route', '(none)') as route, coalesce(e.props->>'cap', '(none)') as cap, coalesce(e.props->>'mode', 'legacy') as mode,
             count(*) as rows,
             coalesce(sum(case when (e.props->>'count') ~ '^[0-9]{1,6}$' then (e.props->>'count')::int else 1 end), 0) as decisions,
             count(distinct e.user_id) as callers,
             count(*) filter (where e.user_id is null) as unattributed_rows
        from app_events e, w
       where e.event = 'rate_limited' and e.created_at >= w.since
       group by 1, 2, 3) t),
  'by_client', (select coalesce(json_agg(t order by t.decisions desc), '[]'::json) from (
      select coalesce(e.props->>'route', '(none)') as route, coalesce(e.props->>'cap', '(none)') as cap, e.props->>'source' as source, e.props->>'app_version' as app_version,
             coalesce(sum(case when (e.props->>'count') ~ '^[0-9]{1,6}$' then (e.props->>'count')::int else 1 end), 0) as decisions
        from app_events e, w
       where e.event = 'rate_limited' and e.props->>'mode' = 'report' and e.created_at >= w.since
       group by 1, 2, 3, 4
       order by decisions desc limit 40) t),
  'callers', (select json_build_object(
      'affected_report', count(distinct e.user_id) filter (where e.props->>'mode' = 'report' and e.user_id is not null),
      'affected_enforced', count(distinct e.user_id) filter (where coalesce(e.props->>'mode', 'enforce') <> 'report' and e.user_id is not null),
      'affected_any', count(distinct e.user_id) filter (where e.user_id is not null))
        from app_events e, w where e.event = 'rate_limited' and e.created_at >= w.since),
  'active_builders', (select count(distinct e.user_id) from app_events e, w where e.event = 'build_started' and e.created_at >= w.since),
  'budget', (select coalesce(json_agg(t order by t.day), '[]'::json) from (
      select d.day::text as day, d.booked_micro, d.calls, d.by_kind, d.by_pool
        from public.vibebuild_spend_daily d, w where d.day >= w.since::date) t)
) as report`.trim();
}

const FORBIDDEN = /\b(insert|update|delete|drop|alter|create|truncate|grant|revoke|copy|call|do|set|vacuum|merge|into|execute|lock|refresh|reindex|comment|listen|notify|pg_sleep)\b/i;

/** Throws unless `sql` is a single SELECT (or WITH ... SELECT) with no write keyword outside string literals and comments. */
export function assertSelectOnly(sql) {
  const bare = String(sql).replace(/'(?:[^']|'')*'/g, "''").replace(/--[^\n]*/g, '').replace(/\/\*[\s\S]*?\*\//g, '').trim().replace(/;\s*$/, '');
  if (bare.includes(';') || !/^(select|with)\b/i.test(bare) || FORBIDDEN.test(bare)) throw new Error('read-only: this script only runs a single SELECT');
  return sql;
}

/** The environment for psql: the shell's own, plus a read-only session enforced by the server whatever the SQL says. */
export function psqlEnv(env = process.env) {
  const opts = String(env.PGOPTIONS ?? '').trim();
  return { ...env, PGOPTIONS: `${opts ? `${opts} ` : ''}-c default_transaction_read_only=on` };
}

const num = (v) => { const n = typeof v === 'string' ? Number(v) : v; return Number.isFinite(n) ? n : 0; };
const round1 = (n) => Math.round(n * 10) / 10;
const usd = (micro) => num(micro) / USD_MICRO;

/** The database answer -> the numbers the enforce decision needs. */
export function summarize(raw, { hours, ceilingUsd = HARD_CEILING_USD }) {
  if (!raw || typeof raw !== 'object') throw new Error('unexpected result: expected one JSON object from the query');
  const cfg = costConfig({});
  const poolCap = { est: 1 - cfg.newReserve, new: 1 - cfg.reserveShare, bot: cfg.botShare, bot_anon: cfg.botAnonShare };

  const decisions = (Array.isArray(raw.decisions) ? raw.decisions : []).map((d) => ({
    route: String(d.route ?? '(none)'), cap: String(d.cap ?? '(none)'), mode: String(d.mode ?? 'legacy'),
    rows: num(d.rows), decisions: num(d.decisions), callers: num(d.callers), unattributedRows: num(d.unattributed_rows),
  })).sort((a, b) => b.decisions - a.decisions || a.route.localeCompare(b.route) || a.cap.localeCompare(b.cap));
  const totals = {};
  for (const d of decisions) totals[d.mode] = (totals[d.mode] ?? 0) + d.decisions;

  const c = raw.callers && typeof raw.callers === 'object' ? raw.callers : {};
  const activeBuilders = num(raw.active_builders);
  const affectedAny = num(c.affected_any);
  const reportRows = decisions.filter((d) => d.mode === 'report');
  const callers = {
    affectedReport: num(c.affected_report), affectedEnforced: num(c.affected_enforced), affectedAny, activeBuilders,
    affectedShareOfBuilders: activeBuilders > 0 ? round1((affectedAny / activeBuilders) * 100) : null,
    unattributedRows: decisions.reduce((t, d) => t + d.unattributedRows, 0),
    // the guard's own would-block rows are written without a person id on purpose; the people count then only covers the older per-route caps
    guardRowsNameNobody: reportRows.length > 0 && reportRows.every((d) => d.callers === 0),
  };

  const clients = (Array.isArray(raw.by_client) ? raw.by_client : []).map((r) => ({
    route: String(r.route ?? '(none)'), cap: String(r.cap ?? '(none)'), source: String(r.source ?? '(none)'), appVersion: String(r.app_version ?? '(none)'), decisions: num(r.decisions),
  }));

  const days = (Array.isArray(raw.budget) ? raw.budget : []).map((d) => {
    const bookedUsd = usd(d.booked_micro);
    const pools = {};
    for (const [name, micro] of Object.entries(d.by_pool && typeof d.by_pool === 'object' ? d.by_pool : {})) {
      const capUsd = poolCap[name] === undefined ? null : Math.round(poolCap[name] * ceilingUsd * 100) / 100;
      pools[name] = { bookedUsd: usd(micro), capUsd, pctOfCap: capUsd ? round1((usd(micro) / capUsd) * 100) : null };
    }
    const byKindUsd = Object.fromEntries(Object.entries(d.by_kind && typeof d.by_kind === 'object' ? d.by_kind : {}).map(([k, v]) => [k, usd(v)]));
    return { day: String(d.day), bookedUsd, calls: num(d.calls), pctOfCeiling: ceilingUsd > 0 ? round1((bookedUsd / ceilingUsd) * 100) : null, pools, byKindUsd };
  });
  const budget = {
    ceilingUsd, days,
    peakPct: days.reduce((m, d) => Math.max(m, d.pctOfCeiling ?? 0), 0),
    daysOver80Pct: days.filter((d) => (d.pctOfCeiling ?? 0) >= 80).length,
    daysOverCeiling: days.filter((d) => d.bookedUsd > ceilingUsd).length,
  };
  return { windowHours: hours, since: raw.since ?? null, decisions, totals, callers, clients, budget };
}

/** Counts from `flyctl logs` text: ip-check and callers lines. Keeps no address (not even the 8-character label) and no id. */
export function parseGuardLogs(text) {
  const ip = { lines: 0, chosenEqualsFlyClientIp: 0, chosenDiffersFromFlyClientIp: 0, noFlyClientIp: 0 };
  const chosen = new Set();
  const callers = new Map();
  for (const line of String(text ?? '').split('\n')) {
    let m = /\[cost-guard\] ip-check chosen=(\S+) fly_client_ip=(\S+)/.exec(line);
    if (m) {
      ip.lines += 1; chosen.add(m[1]);
      if (m[2] === 'none') ip.noFlyClientIp += 1; else if (m[1] === m[2]) ip.chosenEqualsFlyClientIp += 1; else ip.chosenDiffersFromFlyClientIp += 1;
      continue;
    }
    m = /\[cost-guard\] callers kind=(\w+) app_version=(\S+) proved=(\d+) tokenless=(\d+)/.exec(line);
    if (m) {
      const key = `${m[1]}|${m[2]}`;
      const e = callers.get(key) ?? { kind: m[1], appVersion: m[2], proved: 0, tokenless: 0 };
      e.proved += Number(m[3]); e.tokenless += Number(m[4]); callers.set(key, e);
    }
  }
  return {
    ipCheck: ip.lines ? { ...ip, distinctChosen: chosen.size } : null,
    callers: [...callers.values()].map((e) => ({ ...e, tokenlessPct: e.proved + e.tokenless ? round1((e.tokenless / (e.proved + e.tokenless)) * 100) : null })).sort((a, b) => (b.proved + b.tokenless) - (a.proved + a.tokenless)),
  };
}

const pad = (s, n) => String(s).padEnd(n);
const pctText = (p) => (p === null ? '-' : `${p}%`);

export function formatReport(r) {
  const out = [];
  out.push(`Cost guard soak read-out: last ${r.windowHours} h (since ${r.since ?? 'n/a'})`, '');

  out.push('Decisions (rate_limited rows; "decisions" = what each row stands for)');
  if (!r.decisions.length) out.push('  none in the window');
  else {
    out.push(`  ${pad('route', 10)} ${pad('cap', 20)} ${pad('mode', 8)} ${pad('rows', 6)} ${pad('decisions', 10)} people`);
    for (const d of r.decisions) out.push(`  ${pad(d.route, 10)} ${pad(d.cap, 20)} ${pad(d.mode, 8)} ${pad(d.rows, 6)} ${pad(d.decisions, 10)} ${d.callers}`);
  }
  out.push(`  totals by mode: ${Object.entries(r.totals).map(([k, v]) => `${k} ${v}`).join(', ') || 'none'}`, '');

  out.push('Callers');
  out.push(`  distinct people named on any row: ${r.callers.affectedAny} (report ${r.callers.affectedReport}, enforced or older caps ${r.callers.affectedEnforced})`);
  out.push(`  people who started a build in the window: ${r.callers.activeBuilders}${r.callers.affectedShareOfBuilders === null ? '' : `; named share ${r.callers.affectedShareOfBuilders}%`}`);
  out.push(`  rows with no person id: ${r.callers.unattributedRows}`, '');

  out.push(`Daily budget (ceiling ${r.budget.ceilingUsd} USD, booked list prices)`);
  if (!r.budget.days.length) out.push('  no spend rows in the window');
  for (const d of r.budget.days) {
    const pools = Object.entries(d.pools).map(([k, p]) => `${k} ${p.bookedUsd.toFixed(2)}/${p.capUsd === null ? '?' : p.capUsd.toFixed(2)} (${pctText(p.pctOfCap)})`).join(', ');
    out.push(`  ${d.day}  booked ${d.bookedUsd.toFixed(2)} USD = ${pctText(d.pctOfCeiling)} of ceiling, ${d.calls} calls${pools ? `; pools ${pools}` : ''}`);
  }
  out.push(`  peak ${pctText(r.budget.peakPct)}; days at or over 80%: ${r.budget.daysOver80Pct}; days over the ceiling: ${r.budget.daysOverCeiling}`, '');

  out.push('Clients behind the would-be refusals (report mode)');
  if (!r.clients.length) out.push('  none');
  for (const c of r.clients.slice(0, 15)) out.push(`  ${pad(c.route, 10)} ${pad(c.cap, 20)} ${pad(c.source, 9)} ${pad(c.appVersion, 10)} ${c.decisions}`);
  out.push('');

  out.push('Log lines (from the file given with --logs)');
  if (!r.logs) out.push('  no log file given: the ip-check and callers lines live only in the Fly logs, so the address check and the tokenless share are NOT in this read-out');
  else {
    const ic = r.logs.ipCheck;
    if (!ic) out.push('  ip-check: no line seen in the file (report mode logs one a minute per machine)');
    else out.push(`  ip-check: ${ic.lines} lines; chosen equals fly_client_ip ${ic.chosenEqualsFlyClientIp}, differs ${ic.chosenDiffersFromFlyClientIp}, no fly_client_ip ${ic.noFlyClientIp}; distinct chosen ${ic.distinctChosen}`);
    if (!r.logs.callers.length) out.push('  callers: no line seen in the file');
    for (const c of r.logs.callers) out.push(`  callers ${pad(c.kind, 9)} app ${pad(c.appVersion, 8)} proved ${c.proved}, tokenless ${c.tokenless} (${pctText(c.tokenlessPct)})`);
  }
  out.push('');

  out.push('Not measured here');
  if (r.callers.guardRowsNameNobody) out.push('  - the guard writes its decisions without a person id, so how many distinct people a would-block affects is not countable from these rows (clients above are by app version and source only)');
  out.push('  - the in-memory hourly windows are per machine and reset on restart: rows are throttled (one per route, cap and mode every 5 s), "decisions" restores the count');
  out.push('  - identity (GENERATE_AUTH_MODE) counters are in the stats endpoint, not in the database');
  return out.join('\n');
}
