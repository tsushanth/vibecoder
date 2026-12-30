// The dashboard page's browser code (lib/dash/dash.js puts it in every dashboard's index.html). Each function here is written to
// stand alone: the page gets their source text (fn.toString()), and the tests call the very same functions in Node. So no imports,
// no closures over module variables, and every name a function uses is a parameter, a global of the browser, or one of these functions.
// Aggregates are computed in the browser from the data the page carries (the same rows as data.json), so a new file changes every
// figure without a model call. Text is only ever set with textContent / createTextNode: nothing from the data is parsed as HTML.

/** "2026-03-14" -> the group key for a bucket: day "2026-03-14", week "2026-03-09" (its Monday), month "2026-03", quarter "2026-Q1", year "2026". */
export function bucketKey(d, bucket) {
    if (typeof d !== 'string' || !/^\d{4}-\d{2}-\d{2}/.test(d)) return null;
    const y = d.slice(0, 4), m = d.slice(5, 7);
    if (bucket === 'year') return y;
    if (bucket === 'quarter') return y + '-Q' + (Math.floor((parseInt(m, 10) - 1) / 3) + 1);
    if (bucket === 'month') return y + '-' + m;
    if (bucket === 'week') {
        const t = Date.UTC(+y, +m - 1, +d.slice(8, 10));
        if (!Number.isFinite(t)) return null;
        const wd = (new Date(t).getUTCDay() + 6) % 7; // Monday 0
        return new Date(t - wd * 86400000).toISOString().slice(0, 10);
    }
    return d.slice(0, 10);
}

/** One aggregate over a list of cell values: sum, avg, min, max (numbers only), count (rows), distinct (different non-empty values). */
export function aggValues(values, agg) {
    if (agg === 'count') return values.length;
    if (agg === 'distinct') { const s = new Set(); for (const v of values) if (v !== null && v !== undefined && v !== '') s.add(v); return s.size; }
    let n = 0, sum = 0, min = Infinity, max = -Infinity;
    for (const v of values) {
        if (typeof v !== 'number' || !Number.isFinite(v)) continue;
        n++; sum += v; if (v < min) min = v; if (v > max) max = v;
    }
    if (!n) return null;
    if (agg === 'sum') return sum;
    if (agg === 'avg') return sum / n;
    if (agg === 'min') return min;
    if (agg === 'max') return max;
    return null;
}

/** A KPI tile's figure over all rows. */
export function kpiValue(data, kpi) {
    const i = kpi.column ? data.columns.findIndex((c) => c.name === kpi.column) : -1;
    if (kpi.agg === 'count' && i < 0) return data.rows.length;
    if (i < 0) return null;
    const vals = [];
    for (const r of data.rows) { if (kpi.agg === 'count' ? r[i] !== null && r[i] !== '' : true) vals.push(r[i]); }
    return aggValues(vals, kpi.agg);
}

/**
 * A text label's place in time, for text columns that name months, quarters or weekdays ("Jan", "February", "Mar 2026",
 * "2026-04", "Q3", "2026 Q1", "Mon"). -> a number that sorts in calendar order, or null when the label is not one of those.
 * Without this a "Month" column of names sorts by value or alphabetically (Apr, Feb, Jan, Mar).
 */
export function timeOrderKey(label) {
    const t = String(label ?? '').trim().toLowerCase().replace(/[.,]/g, ' ').replace(/\s+/g, ' ');
    if (!t) return null;
    const names = {
        jan: 0, january: 0, feb: 1, february: 1, mar: 2, march: 2, apr: 3, april: 3, may: 4, jun: 5, june: 5, jul: 6, july: 6,
        aug: 7, august: 7, sep: 8, sept: 8, september: 8, oct: 9, october: 9, nov: 10, november: 10, dec: 11, december: 11,
    };
    const days = { mon: 0, monday: 0, tue: 1, tues: 1, tuesday: 1, wed: 2, wednesday: 2, thu: 3, thur: 3, thurs: 3, thursday: 3,
        fri: 4, friday: 4, sat: 5, saturday: 5, sun: 6, sunday: 6 };
    let m = /^(\d{4})[-/](\d{1,2})$/.exec(t);
    if (m) return +m[2] >= 1 && +m[2] <= 12 ? +m[1] * 12 + (+m[2] - 1) : null;
    m = /^(?:(\d{4}) ?-? ?)?q([1-4])(?: ?-? ?(\d{4}))?$/.exec(t);
    if (m) return (+(m[1] || m[3] || 0)) * 4 + (+m[2] - 1);
    m = /^([a-z]+)(?: (\d{4}))?$/.exec(t);
    if (m && Object.prototype.hasOwnProperty.call(names, m[1])) return (m[2] ? +m[2] : 0) * 12 + names[m[1]];
    m = /^(\d{4}) ([a-z]+)$/.exec(t);
    if (m && Object.prototype.hasOwnProperty.call(names, m[2])) return +m[1] * 12 + names[m[2]];
    if (Object.prototype.hasOwnProperty.call(days, t)) return days[t];
    return null;
}

/**
 * A chart's points: rows grouped by x (a date column by its bucket), y aggregated per group. Sorted by label for dates and
 * numbers (in order of time), else by value, largest first; then cut to the chart's limit (with the rest summed as one "+N" slice for a pie
 * of sum/count). -> [{ label, value }]
 */
export function groupRows(data, chart) {
    const xi = data.columns.findIndex((c) => c.name === chart.x);
    if (xi < 0) return [];
    const xType = data.columns[xi].type;
    const yi = chart.y ? data.columns.findIndex((c) => c.name === chart.y) : -1;
    const groups = new Map();
    for (const r of data.rows) {
        let k = r[xi];
        if (k === null || k === undefined || k === '') continue;
        if (xType === 'date') { k = bucketKey(k, chart.bucket || 'month'); if (k === null) continue; }
        else k = String(k);
        let g = groups.get(k);
        if (!g) { g = []; groups.set(k, g); }
        g.push(yi >= 0 ? r[yi] : 1);
    }
    let pts = [];
    for (const [label, vals] of groups) {
        const v = aggValues(vals, chart.agg);
        if (v !== null && Number.isFinite(v)) pts.push({ label, value: v });
    }
    // text labels that all name months, quarters or weekdays are in order of time, like a date column
    const timeKeys = xType === 'text' && pts.length ? pts.map((p) => timeOrderKey(p.label)) : null;
    const timeText = !!timeKeys && timeKeys.every((k) => k !== null);
    if (timeText) pts.forEach((p, i) => { p.order = timeKeys[i]; });
    const byLabel = chart.sort === 'label' || (chart.sort !== 'value' && (xType === 'date' || xType === 'number' || timeText));
    if (byLabel && timeText) pts.sort((a, b) => a.order - b.order);
    else if (byLabel) pts.sort(xType === 'number' ? (a, b) => Number(a.label) - Number(b.label) : (a, b) => (a.label < b.label ? -1 : a.label > b.label ? 1 : 0));
    else pts.sort((a, b) => b.value - a.value);
    const limit = chart.limit || 0;
    if (limit && pts.length > limit) {
        if (chart.type === 'pie' && (chart.agg === 'sum' || chart.agg === 'count')) {
            const tail = pts.slice(limit - 1);
            const rest = tail.reduce((s, p) => s + p.value, 0);
            pts = pts.slice(0, limit - 1).concat([{ label: '+' + tail.length, value: rest, other: true }]); // the rest, as "+N" (no words to translate)
        } else if (byLabel && (chart.type === 'line' || chart.type === 'area')) pts = pts.slice(-limit); // the latest points
        else pts = pts.slice(0, limit);
    }
    if (timeText) for (const p of pts) delete p.order;
    return pts;
}

/** A table's rows: the chosen columns, sorted by one column if asked, at most `limit`. -> { head: string[], rows: any[][] } */
export function tableRows(data, chart) {
    const names = chart.columns && chart.columns.length ? chart.columns : data.columns.slice(0, 6).map((c) => c.name);
    const idx = names.map((n) => data.columns.findIndex((c) => c.name === n)).filter((i) => i >= 0);
    let rows = data.rows;
    const si = chart.sortBy ? data.columns.findIndex((c) => c.name === chart.sortBy) : -1;
    if (si >= 0) {
        const dir = chart.dir === 'asc' ? 1 : -1;
        // a text column of month, quarter or weekday names sorts in calendar order (as in groupRows), not alphabetically
        let timeText = data.columns[si].type === 'text';
        const keys = new Map();
        if (timeText) for (const r of rows) {
            const v = r[si];
            if (v === null || v === undefined || v === '' || keys.has(v)) continue;
            const k = timeOrderKey(v);
            if (k === null) { timeText = false; break; }
            keys.set(v, k);
        }
        if (!keys.size) timeText = false;
        rows = rows.slice().sort((a, b) => {
            const x = timeText ? (keys.has(a[si]) ? keys.get(a[si]) : null) : a[si], y = timeText ? (keys.has(b[si]) ? keys.get(b[si]) : null) : b[si];
            if (x === y) return 0;
            if (x === null || x === undefined) return 1;
            if (y === null || y === undefined) return -1;
            return (x < y ? -1 : 1) * dir;
        });
    }
    return { head: idx.map((i) => data.columns[i].name), rows: rows.slice(0, chart.limit || 20).map((r) => idx.map((i) => r[i])) };
}

/** 1234567 -> "1.23M", 0.5 -> "0.5", with the unit: "$1.2k", "62%", "8 kg". */
export function fmtNum(n, unit) {
    if (typeof n !== 'number' || !Number.isFinite(n)) return '–';
    const a = Math.abs(n);
    let s;
    if (a >= 1e9) s = (n / 1e9).toFixed(a >= 1e10 ? 1 : 2).replace(/\.?0+$/, '') + 'B';
    else if (a >= 1e6) s = (n / 1e6).toFixed(a >= 1e7 ? 1 : 2).replace(/\.?0+$/, '') + 'M';
    else if (a >= 1e4) s = (n / 1e3).toFixed(1).replace(/\.0$/, '') + 'k';
    else if (a >= 1000) s = Math.round(n).toLocaleString('en-US');
    else s = String(Math.round(n * 100) / 100);
    if (!unit) return s;
    if (['$', '€', '£', '¥', '₹', '₩', '₦', 'R$', 'A$', 'C$', 'US$'].includes(unit)) return (n < 0 ? '-' + unit + s.slice(1) : unit + s);
    return /^\p{L}{2,}/u.test(unit) ? s + ' ' + unit : s + unit;
}

/** Axis values for a range that includes 0: round steps (1, 2 or 5 times a power of ten), 3-6 of them. */
export function niceTicks(lo, hi) {
    if (!(hi > lo)) { hi = lo + 1; }
    const raw = (hi - lo) / 4;
    const mag = Math.pow(10, Math.floor(Math.log10(raw)));
    const norm = raw / mag;
    const step = (norm <= 1 ? 1 : norm <= 2 ? 2 : norm <= 5 ? 5 : 10) * mag;
    const out = [];
    for (let v = Math.floor(lo / step) * step; v < hi + step * 0.999; v += step) out.push(Math.round(v / step) * step);
    return out;
}

/** Draws the whole dashboard into the page from the spec and the data (browser only). */
export function drawDashboard(doc, spec, data) {
    const NS = 'http://www.w3.org/2000/svg';
    const el = (tag, attrs, kids) => {
        const e = doc.createElement(tag);
        for (const k in attrs || {}) e.setAttribute(k, attrs[k]);
        for (const c of kids || []) e.appendChild(typeof c === 'string' ? doc.createTextNode(c) : c);
        return e;
    };
    const sv = (tag, attrs, text) => {
        const e = doc.createElementNS(NS, tag);
        for (const k in attrs || {}) e.setAttribute(k, String(attrs[k]));
        if (text !== undefined) e.textContent = text;
        return e;
    };
    const css = getComputedStyle(doc.documentElement);
    const col = (v) => css.getPropertyValue(v).trim();
    const PALETTE = [col('--accent'), '#f59e0b', '#8b5cf6', '#10b981', '#ef4444', '#3b82f6', '#ec4899', '#14b8a6', '#a3a3a3'];
    const short = (s, n) => (s.length > n ? s.slice(0, n - 1) + '…' : s);

    const kpiBox = doc.getElementById('kpis');
    (spec.kpis || []).forEach((k, i) => {
        const v = kpiValue(data, k);
        kpiBox.children[i].querySelector('.v').textContent = fmtNum(v, k.unit);
    });

    function xyChart(chart, pts) {
        const W = 640, H = 300, pl = 56, pr = 12, pt = 16, pb = 48;
        const svg = sv('svg', { viewBox: `0 0 ${W} ${H}`, role: 'img', class: 'chart' });
        if (!pts.length) return svg;
        const vals = pts.map((p) => p.value);
        const t = niceTicks(Math.min(0, ...vals), Math.max(0, ...vals));
        const min = t[0], span = t[t.length - 1] - min || 1;
        const y = (v) => H - pb - ((v - min) / span) * (H - pt - pb);
        const step = (W - pl - pr) / pts.length;
        for (const v of t) {
            svg.appendChild(sv('line', { x1: pl, x2: W - pr, y1: y(v).toFixed(1), y2: y(v).toFixed(1), class: v === 0 ? 'axis' : 'grid' }));
            svg.appendChild(sv('text', { x: pl - 6, y: (y(v) + 4).toFixed(1), 'text-anchor': 'end', class: 'tick' }, fmtNum(v, chart.unit)));
        }
        const longest = Math.min(12, Math.max(...pts.map((p) => String(p.label).length)));
        const fit = Math.max(1, Math.floor((W - pl - pr) / (longest * 7 + 12))); // labels that fit side by side at 12px
        const every = Math.max(1, Math.ceil(pts.length / fit));
        pts.forEach((p, i) => {
            if (i % every) return;
            svg.appendChild(sv('text', { x: (pl + step * (i + 0.5)).toFixed(1), y: H - pb + 18, 'text-anchor': 'middle', class: 'tick' }, short(String(p.label), 12)));
        });
        if (chart.type === 'bar') {
            const bw = Math.max(2, step * 0.7);
            pts.forEach((p, i) => {
                const top = Math.min(y(p.value), y(0)), h = Math.max(1, Math.abs(y(p.value) - y(0)));
                const r = sv('rect', { x: (pl + step * i + (step - bw) / 2).toFixed(1), y: top.toFixed(1), width: bw.toFixed(1), height: h.toFixed(1), rx: 3, fill: PALETTE[0] });
                r.appendChild(sv('title', {}, `${p.label}: ${fmtNum(p.value, chart.unit)}`));
                svg.appendChild(r);
            });
        } else {
            const xy = pts.map((p, i) => [(pl + step * (i + 0.5)).toFixed(1), y(p.value).toFixed(1)]);
            if (chart.type === 'area') svg.appendChild(sv('path', { d: `M${xy[0][0]},${y(Math.max(min, 0)).toFixed(1)} L${xy.map((q) => q.join(',')).join(' L')} L${xy[xy.length - 1][0]},${y(Math.max(min, 0)).toFixed(1)} Z`, fill: PALETTE[0], 'fill-opacity': 0.22 }));
            svg.appendChild(sv('polyline', { points: xy.map((q) => q.join(',')).join(' '), fill: 'none', stroke: PALETTE[0], 'stroke-width': 2.5, 'stroke-linejoin': 'round' }));
            if (pts.length <= 60) pts.forEach((p, i) => {
                const c = sv('circle', { cx: xy[i][0], cy: xy[i][1], r: 3.5, fill: PALETTE[0] });
                c.appendChild(sv('title', {}, `${p.label}: ${fmtNum(p.value, chart.unit)}`));
                svg.appendChild(c);
            });
        }
        return svg;
    }

    function pieChart(chart, pts) {
        const W = 640, H = 300, cx = 150, cy = 150, r = 130;
        const svg = sv('svg', { viewBox: `0 0 ${W} ${H}`, role: 'img', class: 'chart' });
        const use = pts.filter((p) => p.value > 0);
        const total = use.reduce((s, p) => s + p.value, 0);
        if (!total) return svg;
        let a0 = -Math.PI / 2;
        use.forEach((p, i) => {
            const a1 = a0 + (p.value / total) * Math.PI * 2;
            const color = p.other ? PALETTE[8] : PALETTE[i % 8];
            const shape = use.length === 1
                ? sv('circle', { cx, cy, r, fill: color })
                : sv('path', { d: `M${cx},${cy} L${(cx + r * Math.cos(a0)).toFixed(1)},${(cy + r * Math.sin(a0)).toFixed(1)} A${r},${r} 0 ${a1 - a0 > Math.PI ? 1 : 0} 1 ${(cx + r * Math.cos(a1)).toFixed(1)},${(cy + r * Math.sin(a1)).toFixed(1)} Z`, fill: color, class: 'slice' });
            shape.appendChild(sv('title', {}, `${p.label}: ${fmtNum(p.value, chart.unit)}`));
            svg.appendChild(shape);
            if (i < 10) {
                svg.appendChild(sv('rect', { x: 310, y: 24 + i * 26, width: 14, height: 14, rx: 3, fill: color }));
                svg.appendChild(sv('text', { x: 332, y: 36 + i * 26, class: 'leg' }, `${short(String(p.label), 24)} · ${fmtNum(p.value, chart.unit)} (${Math.round((p.value / total) * 100)}%)`));
            }
            a0 = a1;
        });
        return svg;
    }

    function table(chart) {
        const t = tableRows(data, chart);
        const types = t.head.map((n) => (data.columns.find((c) => c.name === n) || {}).type);
        return el('div', { class: 'tw' }, [el('table', {}, [
            el('thead', {}, [el('tr', {}, t.head.map((h, i) => el('th', types[i] === 'number' ? { class: 'n' } : {}, [h])))]),
            el('tbody', {}, t.rows.map((r) => el('tr', {}, r.map((v, i) => el('td', types[i] === 'number' ? { class: 'n' } : {}, [v === null || v === undefined ? '' : types[i] === 'number' ? fmtNum(v) : String(v)]))))),
        ])]);
    }

    const cards = doc.querySelectorAll('.card[data-i]');
    (spec.charts || []).forEach((chart, i) => {
        const body = cards[i] && cards[i].querySelector('.body');
        if (!body) return;
        body.textContent = '';
        if (chart.type === 'table') { body.appendChild(table(chart)); return; }
        const pts = groupRows(data, chart);
        if (!pts.length) { body.appendChild(el('p', { class: 'empty' }, ['–'])); return; }
        body.appendChild(chart.type === 'pie' ? pieChart(chart, pts) : xyChart(chart, pts));
    });
}

/** The functions above as page script source, in an order where each is defined before the call at the end. */
export const RUNTIME_FUNCTIONS = [bucketKey, timeOrderKey, aggValues, kpiValue, groupRows, tableRows, fmtNum, niceTicks, drawDashboard];
