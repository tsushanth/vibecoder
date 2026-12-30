// Dashboard from a spreadsheet (DATA_DASH_ENABLED, off by default). The person's rows arrive from the API already parsed (data.json
// shape below) and are stored with the app; the model never sees them. It gets only a profile (column names and types, a few sample
// rows, summary figures) and writes a small JSON spec (dashboard.json): a title, KPI tiles and charts that each name columns and an
// aggregation. The spec is checked here against the real columns, and the page (index.html) is the same fixed template every time:
// every text escaped, inline SVG, no outside hosts, and the figures computed in the browser from the rows (lib/dash/runtime.js).
// A new file for the same project replaces data.json and re-renders the page from the same spec (lib/dash/routes.js).
//
// data.json: { version: 1, name: "sales.csv", columns: [{ name, type: "number"|"date"|"text" }], rows: [[cell, ...]] }
//   cells: a finite number for "number", "YYYY-MM-DD" for "date", a string for "text", or null.
import { RUNTIME_FUNCTIONS } from './runtime.js';

export const SPEC_FILE = 'dashboard.json';
export const DATA_FILE = 'data.json';
export const CHART_TYPES = ['bar', 'line', 'area', 'pie', 'table'];
export const AGGS = ['sum', 'avg', 'min', 'max', 'count', 'distinct'];
export const NUMERIC_AGGS = ['sum', 'avg', 'min', 'max'];
export const BUCKETS = ['day', 'week', 'month', 'quarter', 'year'];
export const COLUMN_TYPES = ['number', 'date', 'text'];
export const THEMES = {
    light: { bg: '#f6f7f9', fg: '#111827', muted: '#6b7280', card: '#ffffff', line: '#e5e7eb', accent: '#2563eb' },
    dark: { bg: '#0b1120', fg: '#f1f5f9', muted: '#94a3b8', card: '#111a2e', line: '#1f2a44', accent: '#38bdf8' },
};
export const LIMITS = Object.freeze({
    rows: 50000, columns: 50, columnName: 80, cell: 200, dataBytes: 4 * 1024 * 1024,
    title: 90, subtitle: 160, label: 60, unit: 8, kpis: 6, charts: 8, minCharts: 1, tableColumns: 8,
    chartLimit: 50, tableLimit: 100, sampleRows: 5, sampleCell: 40, topValues: 5,
});

const CTRL = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g;
const str = (v, max) => (typeof v === 'string' ? v.replace(CTRL, '').replace(/\s+/g, ' ').trim().slice(0, max) : '');
const HEX = /^#[0-9a-f]{6}$/i;
const DATE = /^\d{4}-\d{2}-\d{2}$/;

/** API rows -> data that renders safely: { ok:true, data } | { ok:false, code: 'no_columns'|'too_many_columns'|'too_many_rows'|'no_rows'|'too_large' }. */
export function normalizeData(raw) {
    if (!raw || typeof raw !== 'object' || !Array.isArray(raw.columns) || !raw.columns.length) return { ok: false, code: 'no_columns' };
    if (raw.columns.length > LIMITS.columns) return { ok: false, code: 'too_many_columns' };
    if (!Array.isArray(raw.rows) || !raw.rows.length) return { ok: false, code: 'no_rows' };
    if (raw.rows.length > LIMITS.rows) return { ok: false, code: 'too_many_rows' };
    const seen = new Set();
    const columns = raw.columns.map((c, i) => {
        let name = str(c?.name, LIMITS.columnName) || `Column ${i + 1}`;
        for (let n = 2; seen.has(name.toLowerCase()); n++) name = `${str(c?.name, LIMITS.columnName - 6) || 'Column'} (${n})`;
        seen.add(name.toLowerCase());
        return { name, type: COLUMN_TYPES.includes(c?.type) ? c.type : 'text' };
    });
    const cell = (v, type) => {
        if (v === null || v === undefined || v === '') return null;
        if (type === 'number') { const n = typeof v === 'number' ? v : Number(v); return Number.isFinite(n) ? n : null; }
        if (type === 'date') return typeof v === 'string' && DATE.test(v.slice(0, 10)) ? v.slice(0, 10) : null;
        const s = str(String(v), LIMITS.cell);
        return s || null;
    };
    const rows = raw.rows.map((r) => columns.map((c, i) => cell(Array.isArray(r) ? r[i] : null, c.type)));
    const data = { version: 1, name: str(raw.name, 120) || 'data', columns, rows };
    if (Buffer.byteLength(JSON.stringify(data)) > LIMITS.dataBytes) return { ok: false, code: 'too_large' };
    return { ok: true, data };
}

/** What the model is told about the data: names, types, summary figures and the first few rows (cells cut short). Nothing else. */
export function profileData(data) {
    const clip = (v) => (typeof v === 'string' && v.length > LIMITS.sampleCell ? v.slice(0, LIMITS.sampleCell - 1) + '…' : v);
    const columns = data.columns.map((c, i) => {
        const vals = data.rows.map((r) => r[i]).filter((v) => v !== null);
        const out = { name: c.name, type: c.type, filled: vals.length };
        const distinct = new Set(vals.slice(0, 20000));
        out.distinct = distinct.size;
        if (c.type === 'number' && vals.length) {
            let min = Infinity, max = -Infinity, sum = 0;
            for (const v of vals) { if (v < min) min = v; if (v > max) max = v; sum += v; }
            Object.assign(out, { min, max, sum: Math.round(sum * 100) / 100, mean: Math.round((sum / vals.length) * 100) / 100 });
        } else if (c.type === 'date' && vals.length) {
            const s = vals.slice().sort();
            Object.assign(out, { min: s[0], max: s[s.length - 1] });
        } else if (c.type === 'text' && vals.length) {
            const counts = new Map();
            for (const v of vals) counts.set(v, (counts.get(v) || 0) + 1);
            out.top = [...counts.entries()].sort((a, b) => b[1] - a[1]).slice(0, LIMITS.topValues).map(([v, n]) => [clip(v), n]);
        }
        return out;
    });
    return { rows: data.rows.length, columns, sample: data.rows.slice(0, LIMITS.sampleRows).map((r) => r.map(clip)) };
}

function findColumn(columns, name) {
    if (typeof name !== 'string') return null;
    const n = name.trim().toLowerCase();
    return columns.find((c) => c.name.toLowerCase() === n) || null;
}

function normalizeKpi(k, columns) {
    if (!k || typeof k !== 'object' || !AGGS.includes(k.agg)) return null;
    const c = findColumn(columns, k.column);
    if (NUMERIC_AGGS.includes(k.agg) && c?.type !== 'number') return null;
    if (k.agg === 'distinct' && !c) return null;
    if (k.column && !c && k.agg !== 'count') return null;
    const label = str(k.label, LIMITS.label) || c?.name || '';
    if (!label) return null;
    const out = { label, agg: k.agg };
    if (c) out.column = c.name;
    const unit = str(k.unit, LIMITS.unit);
    if (unit && k.agg !== 'count' && k.agg !== 'distinct') out.unit = unit;
    return out;
}

const intIn = (v, lo, hi) => (Number.isInteger(v) && v >= lo && v <= hi ? v : null);

function normalizeChart(ch, columns) {
    if (!ch || typeof ch !== 'object' || !CHART_TYPES.includes(ch.type)) return null;
    const title = str(ch.title, LIMITS.title);
    if (!title) return null;
    if (ch.type === 'table') {
        const cols = (Array.isArray(ch.columns) ? ch.columns : []).map((n) => findColumn(columns, n)?.name).filter(Boolean);
        const uniq = [...new Set(cols)].slice(0, LIMITS.tableColumns);
        const out = { type: 'table', title, columns: uniq.length ? uniq : columns.slice(0, 6).map((c) => c.name), limit: intIn(ch.limit, 5, LIMITS.tableLimit) || 20 };
        const sortBy = findColumn(columns, ch.sortBy);
        if (sortBy) { out.sortBy = sortBy.name; out.dir = ch.dir === 'asc' ? 'asc' : 'desc'; }
        return out;
    }
    const x = findColumn(columns, ch.x);
    if (!x) return null;
    const agg = AGGS.includes(ch.agg) ? ch.agg : 'count';
    const y = findColumn(columns, ch.y);
    if (NUMERIC_AGGS.includes(agg) && y?.type !== 'number') return null;
    if (agg === 'distinct' && !y) return null;
    const out = { type: ch.type, title, x: x.name, agg };
    if (y && agg !== 'count') out.y = y.name;
    if (x.type === 'date') out.bucket = BUCKETS.includes(ch.bucket) ? ch.bucket : 'month';
    if (ch.sort === 'value' || ch.sort === 'label') out.sort = ch.sort;
    const limit = intIn(ch.limit, 2, LIMITS.chartLimit);
    out.limit = limit || (ch.type === 'pie' ? 8 : ch.type === 'bar' ? 20 : LIMITS.chartLimit);
    const unit = str(ch.unit, LIMITS.unit);
    if (unit && agg !== 'count' && agg !== 'distinct') out.unit = unit;
    return out;
}

/**
 * Model JSON -> a spec checked against these columns, or null when it is not usable (no chart left). KPIs and charts that name a
 * column the data does not have, or aggregate a column of the wrong type, are dropped. -> { spec, dropped } | null
 */
export function normalizeSpec(raw, columns) {
    if (!raw || typeof raw !== 'object' || !Array.isArray(columns) || !columns.length) return null;
    const rawCharts = Array.isArray(raw.charts) ? raw.charts.slice(0, LIMITS.charts) : [];
    const rawKpis = Array.isArray(raw.kpis) ? raw.kpis.slice(0, LIMITS.kpis) : [];
    const charts = rawCharts.map((c) => normalizeChart(c, columns)).filter(Boolean);
    const kpis = rawKpis.map((k) => normalizeKpi(k, columns)).filter(Boolean);
    if (charts.length < LIMITS.minCharts) return null;
    const spec = { version: 1, title: str(raw.title, LIMITS.title) || 'Dashboard', theme: Object.hasOwn(THEMES, raw.theme) ? raw.theme : 'light', kpis, charts };
    const subtitle = str(raw.subtitle, LIMITS.subtitle);
    if (subtitle) spec.subtitle = subtitle;
    if (typeof raw.accent === 'string' && HEX.test(raw.accent)) spec.accent = raw.accent.toLowerCase();
    const lang = str(raw.lang, 12);
    if (/^[a-z]{2,3}(-[A-Za-z0-9]{2,8})?$/.test(lang)) spec.lang = lang;
    return { spec, dropped: rawCharts.length - charts.length + rawKpis.length - kpis.length };
}

/** Reads the first JSON object out of a model reply (a code fence or a sentence around it is ignored). */
export function parseSpecReply(text) {
    const s = String(text ?? '');
    const start = s.indexOf('{');
    const end = s.lastIndexOf('}');
    if (start < 0 || end <= start) return null;
    try { return JSON.parse(s.slice(start, end + 1)); } catch { return null; }
}

/** The data and spec stored in a project's files: { data, spec } with either null when missing or unreadable. */
export function dashFromFiles(files) {
    let data = null, spec = null;
    try { const d = normalizeData(JSON.parse(files?.[DATA_FILE])); if (d.ok) data = d.data; } catch { /* missing or unreadable */ }
    try { const raw = JSON.parse(files?.[SPEC_FILE]); spec = data ? normalizeSpec(raw, data.columns)?.spec || null : raw && typeof raw === 'object' ? raw : null; } catch { /* missing or unreadable */ }
    return { data, spec };
}

export const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
/** JSON inside <script type="application/json">: "<" never appears raw, so no "</script>" or "<!--" can end the block early. */
export const scriptJson = (v) => JSON.stringify(v).replace(/</g, '\\u003c').replace(/\u2028/g, '\\u2028').replace(/\u2029/g, '\\u2029');

const RUNTIME = `${RUNTIME_FUNCTIONS.map((f) => f.toString()).join('\n')}
(function(){var d=document;function rd(id){return JSON.parse(d.getElementById(id).textContent);}
try{drawDashboard(d,rd('vb-spec'),rd('vb-data'));}catch(e){console.error(e);}
var p=d.getElementById('print');if(p)p.onclick=function(){window.print();};})();`;

/** The dashboard page: one self-contained HTML file (styles, the spec, the rows and the drawing script inline). */
export function renderDashHtml(spec, data) {
    const base = THEMES[spec.theme] || THEMES.light;
    const c = { ...base, ...(spec.accent && { accent: spec.accent }) };
    const kpis = spec.kpis.map((k) => `<div class="kpi"><div class="l">${esc(k.label)}</div><div class="v">–</div></div>`).join('');
    const cards = spec.charts.map((ch, i) => `<section class="card${ch.type === 'table' ? ' wide' : ''}" data-i="${i}"><h2>${esc(ch.title)}</h2><div class="body"></div></section>`).join('\n');
    return `<!DOCTYPE html>
<html lang="${esc(spec.lang || 'en')}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="generator" content="vibebuild-dashboard/1">
<title>${esc(spec.title)}</title>
<style>
:root{--bg:${c.bg};--fg:${c.fg};--muted:${c.muted};--card:${c.card};--line:${c.line};--accent:${c.accent}}
*{box-sizing:border-box;margin:0;padding:0}
body{background:var(--bg);color:var(--fg);font-family:system-ui,-apple-system,"Segoe UI",Roboto,"Noto Sans",sans-serif;line-height:1.4;padding:24px clamp(12px,3vw,40px) 40px}
header{display:flex;align-items:flex-start;justify-content:space-between;gap:16px;margin-bottom:20px}
h1{font-size:clamp(22px,3vw,30px);font-weight:750;letter-spacing:-.01em}
.sub{color:var(--muted);margin-top:4px;font-size:15px}
.meta{color:var(--muted);margin-top:6px;font-size:13px;word-break:break-all}
#print{flex:none;display:inline-flex;align-items:center;justify-content:center;background:var(--card);color:var(--fg);border:1px solid var(--line);border-radius:8px;width:40px;height:40px;cursor:pointer}
#kpis{display:grid;grid-template-columns:repeat(auto-fit,minmax(160px,1fr));gap:12px;margin-bottom:16px}
#kpis:empty{display:none}
.kpi{background:var(--card);border:1px solid var(--line);border-radius:12px;padding:14px 16px}
.kpi .l{color:var(--muted);font-size:13px}
.kpi .v{font-size:28px;font-weight:750;margin-top:4px;font-variant-numeric:tabular-nums;color:var(--accent)}
#charts{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,420px),1fr));gap:16px}
.card{background:var(--card);border:1px solid var(--line);border-radius:12px;padding:16px;min-width:0}
.card.wide{grid-column:1/-1}
.card h2{font-size:15px;font-weight:650;margin-bottom:10px}
.chart{width:100%;height:auto;display:block}
.chart text{fill:var(--muted);font-size:12px}
.chart .leg{fill:var(--fg);font-size:13px}
.chart .grid{stroke:var(--line);stroke-width:1}
.chart .axis{stroke:var(--muted);stroke-width:1}
.chart .slice{stroke:var(--card);stroke-width:2}
.empty{color:var(--muted);padding:24px 0;text-align:center}
.tw{overflow-x:auto}
table{border-collapse:collapse;width:100%;font-size:13px}
th,td{padding:6px 10px;border-bottom:1px solid var(--line);text-align:left;white-space:nowrap;max-width:280px;overflow:hidden;text-overflow:ellipsis}
th{color:var(--muted);font-weight:600}
.n{text-align:right;font-variant-numeric:tabular-nums}
@media (max-width:520px){header{flex-direction:column}.kpi .v{font-size:22px}}
@media print{@page{margin:12mm}body{background:#fff;padding:0;-webkit-print-color-adjust:exact;print-color-adjust:exact}#print{display:none}
.card,.kpi{break-inside:avoid;page-break-inside:avoid}#charts{grid-template-columns:1fr 1fr}.tw{overflow:visible}}
</style>
</head>
<body>
<header><div><h1>${esc(spec.title)}</h1>${spec.subtitle ? `<p class="sub">${esc(spec.subtitle)}</p>` : ''}<p class="meta">${esc(data.name)}</p></div><button id="print" type="button" aria-label="Save as PDF" title="Save as PDF"><svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M6 9V3h12v6"/><rect x="3" y="9" width="18" height="8" rx="2"/><path d="M6 14h12v7H6z"/></svg></button></header>
<div id="kpis">${kpis}</div>
<div id="charts">
${cards}
</div>
<script type="application/json" id="vb-spec">${scriptJson(spec)}</script>
<script type="application/json" id="vb-data">${scriptJson(data)}</script>
<script>${RUNTIME}</script>
</body>
</html>
`;
}

/** The files a dashboard project holds: the rows, the spec (source of truth for changes) and the page rendered from both. */
export function dashFiles(spec, data) {
    return { [DATA_FILE]: JSON.stringify(data) + '\n', [SPEC_FILE]: JSON.stringify(spec, null, 2) + '\n', 'index.html': renderDashHtml(spec, data) };
}
