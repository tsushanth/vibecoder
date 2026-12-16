// Visitor analytics of one published app (GET /api/projects/:id/analytics). Pure helpers: parsing only, so node can test them.
// Counts and event names only: nothing identifies a visitor.

export const METRICS = ['visitors', 'pageviews', 'returning', 'signups'] as const;
export type Metric = (typeof METRICS)[number];
export type DayValue = { day: string; value: number };
export type AppAnalytics = {
  days: number;
  since: string | null;
  totals: Record<Metric, number>;
  series: Record<Metric, DayValue[]>;
  events: { name: string; count: number }[];
};

const DAY = /^\d{4}-\d{2}-\d{2}$/;
const EVENT = /^[a-z0-9_-]{1,40}$/;
const count = (v: unknown): number | null => (typeof v === 'number' && Number.isInteger(v) && v >= 0 ? v : null);

/** Null when the answer is not usable: a missing number is never shown as zero. */
export function parseAppAnalytics(body: unknown): AppAnalytics | null {
  const b = (body && typeof body === 'object' ? body : {}) as Record<string, unknown>;
  const t = (b.totals && typeof b.totals === 'object' ? b.totals : null) as Record<string, unknown> | null;
  const s = (b.series && typeof b.series === 'object' ? b.series : {}) as Record<string, unknown>;
  if (!t) return null;
  const totals = {} as Record<Metric, number>;
  const series = {} as Record<Metric, DayValue[]>;
  for (const m of METRICS) {
    const n = count(t[m]);
    if (n === null) return null;
    totals[m] = n;
    series[m] = (Array.isArray(s[m]) ? (s[m] as unknown[]) : [])
      .map((r) => (r && typeof r === 'object' ? (r as Record<string, unknown>) : {}))
      .filter((r) => typeof r.day === 'string' && DAY.test(r.day) && count(r.value) !== null)
      .map((r) => ({ day: r.day as string, value: r.value as number }));
  }
  const events = (Array.isArray(b.events) ? b.events : [])
    .map((e) => (e && typeof e === 'object' ? (e as Record<string, unknown>) : {}))
    .filter((e) => typeof e.name === 'string' && EVENT.test(e.name) && count(e.count) !== null)
    .slice(0, 10)
    .map((e) => ({ name: e.name as string, count: e.count as number }));
  const days = count(b.days) ?? 7;
  const since = typeof b.since === 'string' && DAY.test(b.since) ? b.since : null;
  return { days, since, totals, series, events };
}

/** One value per day from `from` to `to` (inclusive, UTC), zero where the series has no row: for a small bar strip. */
export function fillDays(series: DayValue[], days: number, today: Date = new Date()): DayValue[] {
  const byDay = new Map(series.map((r) => [r.day, r.value]));
  const out: DayValue[] = [];
  const end = Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), today.getUTCDate());
  for (let i = days - 1; i >= 0; i--) {
    const day = new Date(end - i * 86_400_000).toISOString().slice(0, 10);
    out.push({ day, value: byDay.get(day) ?? 0 });
  }
  return out;
}
