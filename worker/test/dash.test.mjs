import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import express from 'express';
import { normalizeData, normalizeSpec, profileData, renderDashHtml, dashFiles, dashFromFiles, parseSpecReply, scriptJson, LIMITS, SPEC_FILE, DATA_FILE } from '../lib/dash/dash.js';
import { bucketKey, timeOrderKey, aggValues, kpiValue, groupRows, tableRows, fmtNum, niceTicks, RUNTIME_FUNCTIONS } from '../lib/dash/runtime.js';
import { buildDash, newDashMessage, editDashMessage, DASH_SYSTEM } from '../lib/dash/build.js';
import { registerDashRoutes, refreshDash, dataDashEnabled } from '../lib/dash/routes.js';

const raw = {
    name: 'sales.csv',
    columns: [{ name: 'Date', type: 'date' }, { name: 'Region', type: 'text' }, { name: 'Revenue', type: 'number' }, { name: 'Units', type: 'number' }],
    rows: [
        ['2026-01-05', 'West', 100, 2],
        ['2026-01-20', 'East', 50, 1],
        ['2026-02-03', 'West', 70.5, 3],
        ['2026-02-28', 'North', null, 1],
        ['2026-03-01', 'East', 30, 2],
        ['bad-date', '', 'x', 4],
    ],
};
const data = normalizeData(raw).data;
const goodSpec = {
    title: 'Sales overview', subtitle: 'Q1', lang: 'en', theme: 'dark', accent: '#FF8800',
    kpis: [{ label: 'Revenue', agg: 'sum', column: 'revenue', unit: '$' }, { label: 'Orders', agg: 'count' }, { label: 'Regions', agg: 'distinct', column: 'Region' }],
    charts: [
        { type: 'line', title: 'Revenue by month', x: 'Date', y: 'Revenue', agg: 'sum', bucket: 'month', unit: '$' },
        { type: 'bar', title: 'Revenue by region', x: 'Region', y: 'Revenue', agg: 'sum' },
        { type: 'pie', title: 'Orders by region', x: 'Region', agg: 'count' },
        { type: 'table', title: 'Biggest orders', columns: ['Date', 'Region', 'Revenue'], sortBy: 'Revenue', dir: 'desc', limit: 5 },
    ],
};

test('normalizeData coerces cells by column type and drops nothing silently', () => {
    const r = normalizeData(raw);
    assert.ok(r.ok);
    assert.equal(r.data.rows.length, 6);
    assert.deepEqual(r.data.rows[5], [null, null, null, 4]); // bad date, empty text, text in a number column -> null
    assert.equal(r.data.version, 1);
    assert.equal(r.data.name, 'sales.csv');
});

test('normalizeData enforces the limits and fixes column names', () => {
    assert.equal(normalizeData(null).code, 'no_columns');
    assert.equal(normalizeData({ columns: [{ name: 'a' }], rows: [] }).code, 'no_rows');
    assert.equal(normalizeData({ columns: Array.from({ length: 51 }, (_, i) => ({ name: `c${i}` })), rows: [[1]] }).code, 'too_many_columns');
    assert.equal(normalizeData({ columns: [{ name: 'a' }], rows: Array.from({ length: LIMITS.rows + 1 }, () => ['x']) }).code, 'too_many_rows');
    assert.equal(normalizeData({ columns: [{ name: 'a' }], rows: Array.from({ length: 30000 }, () => ['x'.repeat(200)]) }).code, 'too_large');
    const d = normalizeData({ columns: [{ name: 'Name' }, { name: 'name' }, { name: '' }, { name: 'x', type: 'weird' }], rows: [['a', 'b', 'c', 'd']] }).data;
    assert.deepEqual(d.columns.map((c) => c.name), ['Name', 'name (2)', 'Column 3', 'x']);
    assert.equal(d.columns[3].type, 'text');
});

test('profileData gives the model names, types, figures and 5 sample rows only', () => {
    const many = normalizeData({ ...raw, rows: Array.from({ length: 40 }, (_, i) => ['2026-01-01', i === 39 ? 'SECRET-LAST-ROW' : 'West', i, 1]) }).data;
    const p = profileData(many);
    assert.equal(p.rows, 40);
    assert.equal(p.sample.length, 5);
    assert.deepEqual(p.columns[2], { name: 'Revenue', type: 'number', filled: 40, distinct: 40, min: 0, max: 39, sum: 780, mean: 19.5 });
    assert.deepEqual(p.columns[0], { name: 'Date', type: 'date', filled: 40, distinct: 1, min: '2026-01-01', max: '2026-01-01' });
    assert.deepEqual(p.columns[1].top[0], ['West', 39]);
    const msg = newDashMessage({ prompt: 'sales by region', data: many });
    assert.ok(msg.includes('sales by region'));
    // a value seen once outside the sample rows reaches the model only as one of the top values, cut short; never a whole row
    assert.ok(!msg.includes('"2026-01-01","SECRET-LAST-ROW",39'));
    const long = normalizeData({ columns: [{ name: 't' }], rows: [['y'.repeat(150)]] }).data;
    assert.equal(profileData(long).sample[0][0].length, LIMITS.sampleCell);
});

test('normalizeSpec matches columns case-insensitively and drops what does not fit', () => {
    const { spec, dropped } = normalizeSpec(goodSpec, data.columns);
    assert.equal(dropped, 0);
    assert.equal(spec.kpis[0].column, 'Revenue');
    assert.equal(spec.theme, 'dark');
    assert.equal(spec.accent, '#ff8800');
    assert.equal(spec.charts[0].bucket, 'month');
    assert.equal(spec.charts[1].limit, 20);
    assert.equal(spec.charts[2].limit, 8);
    assert.equal(spec.charts[2].y, undefined);
    const bad = normalizeSpec({
        kpis: [{ label: 'x', agg: 'sum', column: 'Region' }, { label: 'y', agg: 'avg', column: 'Nope' }, { agg: 'median', column: 'Revenue' }],
        charts: [
            { type: 'bar', title: 'Sum of text', x: 'Date', y: 'Region', agg: 'sum' },
            { type: 'bar', title: 'Unknown x', x: 'Country', agg: 'count' },
            { type: 'scatter', title: 'x', x: 'Date' },
            { type: 'bar', title: '', x: 'Region', agg: 'count' },
            { type: 'area', title: 'Units over time', x: 'date', y: 'Units', agg: 'avg', bucket: 'fortnight', limit: 999 },
        ],
        theme: 'neon', accent: 'red',
    }, data.columns);
    assert.equal(bad.spec.kpis.length, 0);
    assert.equal(bad.spec.charts.length, 1);
    assert.equal(bad.dropped, 7);
    assert.equal(bad.spec.charts[0].bucket, 'month');
    assert.equal(bad.spec.charts[0].limit, LIMITS.chartLimit);
    assert.equal(bad.spec.theme, 'light');
    assert.equal(bad.spec.title, 'Dashboard');
    assert.equal(normalizeSpec({ charts: [{ type: 'bar', title: 't', x: 'Nope' }] }, data.columns), null);
    assert.equal(normalizeSpec(null, data.columns), null);
});

test('runtime: buckets, aggregates, groups and tables', () => {
    assert.equal(bucketKey('2026-03-14', 'month'), '2026-03');
    assert.equal(bucketKey('2026-03-14', 'quarter'), '2026-Q1');
    assert.equal(bucketKey('2026-12-31', 'quarter'), '2026-Q4');
    assert.equal(bucketKey('2026-03-14', 'week'), '2026-03-09'); // a Saturday -> its Monday
    assert.equal(bucketKey('2026-03-09', 'week'), '2026-03-09');
    assert.equal(bucketKey('2026-03-14', 'year'), '2026');
    assert.equal(bucketKey(null, 'month'), null);
    assert.equal(aggValues([1, 2, null, 'x', 3], 'sum'), 6);
    assert.equal(aggValues([1, 2, 3], 'avg'), 2);
    assert.equal(aggValues([null], 'sum'), null);
    assert.equal(aggValues(['a', 'a', null, 'b'], 'distinct'), 2);
    const spec = normalizeSpec(goodSpec, data.columns).spec;
    assert.equal(kpiValue(data, spec.kpis[0]), 250.5);
    assert.equal(kpiValue(data, spec.kpis[1]), 6);
    assert.equal(kpiValue(data, spec.kpis[2]), 3);
    assert.deepEqual(groupRows(data, spec.charts[0]), [{ label: '2026-01', value: 150 }, { label: '2026-02', value: 70.5 }, { label: '2026-03', value: 30 }]);
    assert.deepEqual(groupRows(data, spec.charts[1]), [{ label: 'West', value: 170.5 }, { label: 'East', value: 80 }]); // North has no revenue
    assert.deepEqual(groupRows(data, spec.charts[2]).map((p) => p.label), ['West', 'East', 'North']);
    assert.deepEqual(groupRows(data, { ...spec.charts[2], limit: 2 }), [{ label: 'West', value: 2 }, { label: '+2', value: 3, other: true }]);
    assert.deepEqual(groupRows(data, { ...spec.charts[0], limit: 2 }).map((p) => p.label), ['2026-02', '2026-03']); // the latest points
    const t = tableRows(data, spec.charts[3]);
    assert.deepEqual(t.head, ['Date', 'Region', 'Revenue']);
    assert.deepEqual(t.rows[0], ['2026-01-05', 'West', 100]);
    assert.equal(t.rows.length, 5);
    assert.equal(fmtNum(1234567, '$'), '$1.23M');
    assert.equal(fmtNum(12500), '12.5k');
    assert.equal(fmtNum(62, '%'), '62%');
    assert.equal(fmtNum(8, 'kg'), '8 kg');
    assert.equal(fmtNum(-1500, '$'), '-$1,500');
    assert.equal(fmtNum(null), '–');
    assert.deepEqual(niceTicks(0, 13037), [0, 5000, 10000, 15000]);
    assert.deepEqual(niceTicks(0, 49), [0, 20, 40, 60]);
    assert.deepEqual(niceTicks(-30, 70), [-50, 0, 50, 100]);
    assert.deepEqual(niceTicks(0, 0), [0, 0.5, 1]);
});

test('renderDashHtml: one escaped page, no outside hosts, print styles, the data inline and unbreakable', () => {
    const hostile = normalizeData({ name: '<img src=x onerror=alert(1)>.csv', columns: [{ name: '</script><script>alert(1)</script>', type: 'text' }, { name: 'v', type: 'number' }], rows: [['<!-- </script>', 1], ['\u2028x', 2]] }).data;
    const spec = normalizeSpec({ title: '<b>Hi</b> & "you"', kpis: [{ label: '<i>', agg: 'count' }], charts: [{ type: 'bar', title: '<svg onload=x>', x: '</script><script>alert(1)</script>', y: 'v', agg: 'sum' }] }, hostile.columns).spec;
    const html = renderDashHtml(spec, hostile);
    assert.ok(html.startsWith('<!DOCTYPE html>'));
    assert.ok(html.includes('<title>&lt;b&gt;Hi&lt;/b&gt; &amp; &quot;you&quot;</title>'));
    assert.ok(html.includes('&lt;svg onload=x&gt;'));
    assert.ok(!html.includes('<img src=x'));
    assert.equal((html.match(/<\/script>/g) || []).length, 3); // only the three blocks' own ends
    assert.ok(!/(src|href)=["']?(https?:)?\/\//i.test(html));
    assert.ok(!/@import|url\(/i.test(html));
    assert.ok(html.includes('@media print'));
    assert.ok(html.includes('aria-label="Save as PDF"'));
    const json = html.match(/<script type="application\/json" id="vb-data">([\s\S]*?)<\/script>/)[1];
    assert.deepEqual(JSON.parse(json), hostile);
    assert.equal(scriptJson('a<b\u2028'), '"a\\u003cb\\u2028"');
});

test('the page script runs: every runtime function is self-contained and the dashboard draws', () => {
    const spec = normalizeSpec(goodSpec, data.columns).spec;
    const html = renderDashHtml(spec, data);
    const script = html.match(/<script>([\s\S]*?)<\/script>/)[1];
    // a tiny DOM: enough for drawDashboard (createElement/NS, text, attributes, the KPI and card slots)
    const made = [];
    const node = (tag) => { const n = { tag, attrs: {}, children: [], textContent: '', setAttribute(k, v) { this.attrs[k] = v; }, appendChild(c) { this.children.push(c); return c; } }; made.push(n); return n; };
    const kpiSlots = spec.kpis.map(() => { const v = node('div'); return { querySelector: () => v, v }; });
    const cardBodies = spec.charts.map(() => node('div'));
    const json = (id) => html.match(new RegExp(`<script type="application/json" id="${id}">([\\s\\S]*?)</script>`))[1];
    const doc = {
        documentElement: {},
        createElement: node, createElementNS: (ns, tag) => node(tag), createTextNode: (t) => ({ text: t }),
        getElementById: (id) => (id === 'kpis' ? { children: kpiSlots } : id === 'print' ? {} : { textContent: json(id) }),
        querySelectorAll: () => cardBodies.map((b) => ({ querySelector: () => b })),
    };
    const errors = [];
    vm.runInNewContext(script, { document: doc, window: { print() {} }, getComputedStyle: () => ({ getPropertyValue: () => '#123456' }), console: { error: (e) => errors.push(e) }, JSON, Math, Number, String, Set, Map, Date, Array, Object, Infinity });
    assert.deepEqual(errors, []);
    assert.deepEqual(kpiSlots.map((k) => k.v.textContent), ['$250.5', '6', '3']);
    assert.equal(cardBodies[0].children[0].tag, 'svg');
    assert.ok(made.some((n) => n.tag === 'polyline'));
    assert.ok(made.some((n) => n.tag === 'path' && n.attrs.class === 'slice'));
    assert.equal(cardBodies[3].children[0].children[0].tag, 'table');
    assert.equal(RUNTIME_FUNCTIONS.length, 9);
});

test('dashFiles / dashFromFiles round trip', () => {
    const spec = normalizeSpec(goodSpec, data.columns).spec;
    const files = dashFiles(spec, data);
    assert.deepEqual(Object.keys(files).sort(), ['dashboard.json', 'data.json', 'index.html']);
    const back = dashFromFiles(files);
    assert.deepEqual(back.data, data);
    assert.deepEqual(back.spec, spec);
    assert.deepEqual(dashFromFiles({}), { data: null, spec: null });
    assert.equal(parseSpecReply('```json\n{"a":1}\n```').a, 1);
    assert.equal(parseSpecReply('nope'), null);
});

function fakeLlm(replies) {
    const calls = [];
    return { calls, isOpen: () => false, chat: async (o) => { calls.push(o); const r = replies.shift(); if (r instanceof Error) throw r; return { text: r, costUsd: 0.001 }; } };
}

test('buildDash: asks once more with the reason, sends only the profile, never the rows', async () => {
    const many = normalizeData({ ...raw, rows: Array.from({ length: 30 }, (_, i) => ['2026-01-01', 'West', i === 20 ? 12.3456 : i, 1]) }).data;
    const llm = fakeLlm(['{"charts":[{"type":"bar","title":"x","x":"Nope"}]}', JSON.stringify(goodSpec)]);
    const r = await buildDash({ llm, models: ['m1'], message: newDashMessage({ prompt: 'Show sales', data: many }), data: many });
    assert.ok(r.ok);
    assert.equal(r.attempts, 2);
    assert.equal(r.costUsd, 0.002);
    assert.equal(r.spec.charts.length, 4);
    assert.ok(llm.calls[1].messages[3].content.includes('"Revenue"'));
    assert.equal(llm.calls[0].messages[0].content, DASH_SYSTEM);
    const sent = JSON.stringify(llm.calls.map((c) => c.messages));
    assert.ok(!sent.includes('12.3456')); // row 21 is not in the sample; only its effect on the rounded sum and mean is
    assert.ok(r.files['data.json'].includes('12.3456'));
});

test('buildDash: next model after a failure; gives up with a cause', async () => {
    const llm = fakeLlm([Object.assign(new Error('x'), { costUsd: 0.0005 }), JSON.stringify(goodSpec)]);
    const r = await buildDash({ llm, models: ['a', 'b'], message: 'm', data });
    assert.equal(r.model, 'b');
    const bad = await buildDash({ llm: fakeLlm(['no', 'still no']), models: ['a'], message: 'm', data });
    assert.deepEqual([bad.ok, bad.cause], [false, 'invalid_spec']);
    assert.equal((await buildDash({ llm: null, models: ['a'], message: 'm', data })).cause, 'no_llm');
});

test('editDashMessage carries the current spec, the change and the profile', () => {
    const spec = normalizeSpec(goodSpec, data.columns).spec;
    const m = editDashMessage({ spec, data, change: 'add a chart of units by month' });
    assert.ok(m.includes('add a chart of units by month'));
    assert.ok(m.includes('"Revenue by month"'));
    assert.ok(m.includes('"rows":6'));
});

function tmpProject(files) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dash-'));
    for (const [k, v] of Object.entries(files)) fs.writeFileSync(path.join(dir, k), v);
    return dir;
}

test('refreshDash keeps the spec, recomputes from new rows, refuses when no chart fits', () => {
    const spec = normalizeSpec(goodSpec, data.columns).spec;
    const dir = tmpProject(dashFiles(spec, data));
    const next = { ...raw, name: 'sales-april.csv', rows: [['2026-04-02', 'South', 500, 9]] };
    const r = refreshDash(dir, next);
    assert.ok(r.ok);
    assert.equal(r.dropped, 0);
    assert.ok(r.files[DATA_FILE].includes('South'));
    assert.deepEqual(JSON.parse(r.files[SPEC_FILE]), spec);
    // fewer columns: charts that need Revenue go, the rest stay
    const fewer = refreshDash(dir, { name: 'r.csv', columns: [{ name: 'Region', type: 'text' }], rows: [['West']] });
    assert.ok(fewer.ok);
    assert.equal(fewer.spec.charts.map((c) => c.title).join('|'), 'Orders by region|Biggest orders');
    assert.equal(refreshDash(dir, { name: 'x.csv', columns: [{ name: 'Other', type: 'text' }], rows: [['a']] }).ok, true); // table falls back to the new columns
    const onlyCharts = tmpProject(dashFiles(normalizeSpec({ charts: [goodSpec.charts[1]] }, data.columns).spec, data));
    assert.equal(refreshDash(onlyCharts, { name: 'x.csv', columns: [{ name: 'Other', type: 'text' }], rows: [['a']] }).code, 'columns_changed');
    assert.equal(refreshDash(tmpProject({ 'index.html': 'x' }), raw).code, 'not_a_dashboard');
    assert.equal(refreshDash(dir, { columns: [] }).code, 'no_columns');
});

async function serve(deps) {
    const app = express(); app.use(express.json({ limit: '50mb' }));
    registerDashRoutes(app, { authMiddleware: (req, res, next) => (req.headers['x-worker-secret'] === 's' ? next() : res.status(401).json({})), ...deps });
    const srv = await new Promise((r) => { const s = app.listen(0, '127.0.0.1', () => r(s)); });
    return { url: `http://127.0.0.1:${srv.address().port}`, close: () => new Promise((r) => srv.close(r)) };
}

test('POST /data-dash/refresh: off -> 404; on -> commits the new data and returns the bundle', async () => {
    const spec = normalizeSpec(goodSpec, data.columns).spec;
    const projectsDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dashp-'));
    let on = false, committed = null;
    const srv = await serve({
        enabled: () => on, projectsDir, cleanup: () => {},
        checkout: (repo, dir) => { for (const [k, v] of Object.entries(dashFiles(spec, data))) fs.writeFileSync(path.join(dir, k), v); },
        writeFiles: (dir, files) => { for (const [k, v] of Object.entries(files)) fs.writeFileSync(path.join(dir, k), v); },
        commit: (dir, msg) => { committed = { msg, data: fs.readFileSync(path.join(dir, DATA_FILE), 'utf8') }; return 'abc1234'; },
        zip: async () => ({ base64: 'UEsFBg==', sizeBytes: 4 }), list: () => ['data.json'],
    });
    const post = (body, secret = 's') => fetch(`${srv.url}/data-dash/refresh`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-worker-secret': secret }, body: JSON.stringify(body) });
    try {
        assert.equal((await post({ repoName: 'r1', data: raw })).status, 404);
        on = true;
        assert.equal((await post({ repoName: 'r1', data: raw }, 'wrong')).status, 401);
        assert.equal((await post({ repoName: '../x', data: raw })).status, 400);
        assert.equal((await (await post({ repoName: 'r1', data: { columns: [] } })).json()).code, 'no_columns');
        const r = await post({ projectId: 'p1', repoName: 'r1', data: { ...raw, name: 'april.csv', rows: [['2026-04-02', 'South', 500, 9]] } });
        assert.equal(r.status, 200);
        const body = await r.json();
        assert.deepEqual([body.success, body.commitSha, body.charts, body.dropped, body.bundle], [true, 'abc1234', 4, 0, 'UEsFBg==']);
        assert.equal(committed.msg, 'Data: april.csv');
        assert.ok(committed.data.includes('South'));
        const gone = await post({ repoName: 'r1', data: { name: 'x', columns: [{ name: 'Q', type: 'text' }], rows: [['a']] } });
        assert.equal(gone.status, 200); // the table survives with the new columns
    } finally { await srv.close(); }
    assert.equal(dataDashEnabled({}), false);
    assert.equal(dataDashEnabled({ DATA_DASH_ENABLED: 'true' }), true);
});

test('month names in a text column keep calendar order (first build and a "put months in calendar order" change)', () => {
    // the Jan-Apr file from the live test: before the fix the chart came out Apr, Mar, Feb, Jan (by value) or Apr, Feb, Jan, Mar (by label)
    const data = { columns: [{ name: 'Month', type: 'text' }, { name: 'Sales', type: 'number' }],
        rows: [['Feb', 150], ['Apr', 300], ['Jan', 100], ['Mar', 200], ['Jan', 50]] };
    const chart = { type: 'bar', title: 'Sales by month', x: 'Month', y: 'Sales', agg: 'sum' };
    const order = (c) => groupRows(data, c).map((p) => p.label);
    assert.deepEqual(order(chart), ['Jan', 'Feb', 'Mar', 'Apr']); // first build, no sort given
    assert.deepEqual(order({ ...chart, sort: 'label' }), ['Jan', 'Feb', 'Mar', 'Apr']); // the change asks for label order
    assert.deepEqual(order({ ...chart, sort: 'value' }), ['Apr', 'Mar', 'Feb', 'Jan']); // ranking by size still works when asked
    assert.deepEqual(groupRows(data, chart)[0], { label: 'Jan', value: 150 }); // no extra fields on the points
    assert.deepEqual(order({ ...chart, type: 'line', limit: 2 }), ['Mar', 'Apr']); // a line keeps the latest months
    // other spellings
    const lab = (labels) => groupRows({ columns: data.columns, rows: labels.map((l, i) => [l, i + 1]) }, chart).map((p) => p.label);
    assert.deepEqual(lab(['December', 'march', 'Sept', 'January']), ['January', 'march', 'Sept', 'December']);
    assert.deepEqual(lab(['Feb 2027', 'Dec 2026', 'Jan 2027']), ['Dec 2026', 'Jan 2027', 'Feb 2027']);
    assert.deepEqual(lab(['2026-11', '2027-01', '2026-12']), ['2026-11', '2026-12', '2027-01']);
    assert.deepEqual(lab(['Q3', 'Q1', 'Q4', 'Q2']), ['Q1', 'Q2', 'Q3', 'Q4']);
    assert.deepEqual(lab(['Wed', 'Mon', 'Sun', 'Tue']), ['Mon', 'Tue', 'Wed', 'Sun']);
    // ordinary categories are unchanged (by value, largest first), even if one happens to look like a month
    assert.deepEqual(lab(['West', 'May', 'East']), ['East', 'May', 'West']);
});

test('timeOrderKey reads months, quarters and weekdays and nothing else', () => {
    assert.equal(timeOrderKey('Jan'), 0);
    assert.equal(timeOrderKey('april'), 3);
    assert.equal(timeOrderKey('Mar 2026'), 2026 * 12 + 2);
    assert.equal(timeOrderKey('2026 Mar'), 2026 * 12 + 2);
    assert.equal(timeOrderKey('2026-13'), null);
    assert.equal(timeOrderKey('2026 Q2'), 2026 * 4 + 1);
    assert.equal(timeOrderKey('Q5'), null);
    assert.equal(timeOrderKey('West'), null);
    assert.equal(timeOrderKey('constructor'), null);
    assert.equal(timeOrderKey(''), null);
    assert.equal(timeOrderKey(null), null);
});

test('a table sorted by a column of month names is in calendar order', () => {
    const data = { columns: [{ name: 'Month', type: 'text' }, { name: 'Sales', type: 'number' }],
        rows: [['Feb', 150], ['Apr', 300], ['Jan', 100], ['Mar', 200], ['Jan', 50], ['', 5]] };
    const t = (dir) => tableRows(data, { type: 'table', columns: ['Month', 'Sales'], sortBy: 'Month', dir, limit: 10 }).rows.map((r) => r[0]);
    assert.deepEqual(t('asc'), ['Jan', 'Jan', 'Feb', 'Mar', 'Apr', '']); // empty cells last
    assert.deepEqual(t('desc'), ['Apr', 'Mar', 'Feb', 'Jan', 'Jan', '']);
    // ordinary text still sorts alphabetically
    const other = { columns: data.columns, rows: [['West', 1], ['May', 2], ['East', 3]] };
    assert.deepEqual(tableRows(other, { type: 'table', columns: ['Month'], sortBy: 'Month', dir: 'asc', limit: 10 }).rows.map((r) => r[0]), ['East', 'May', 'West']);
});
