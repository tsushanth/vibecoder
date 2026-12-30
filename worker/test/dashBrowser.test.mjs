// The dashboard page in a real browser (offline, served from memory): it draws without errors, asks no other host, fits a phone
// screen and prints. Skipped without Chrome and puppeteer-core (CI sets CHROME_PATH).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { normalizeData, normalizeSpec, renderDashHtml } from '../lib/dash/dash.js';
import { LAUNCH_ARGS, serveFromMemory, CHECK_ORIGIN } from '../lib/browsercheck.js';

const CHROME = process.env.CHROME_PATH || ['/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', '/usr/bin/chromium-browser', '/usr/bin/google-chrome'].find((p) => fs.existsSync(p));
let pp = null;
try { pp = (await import('puppeteer-core')).default; } catch { pp = null; }
const real = (n, f) => test(n, { skip: CHROME && pp ? false : 'needs Chrome and puppeteer-core' }, f);

const regions = ['West', 'East', 'North', '<b>South</b>'];
const rows = Array.from({ length: 3000 }, (_, i) => [new Date(Date.UTC(2026, 0, 1) + (i % 200) * 86400000).toISOString().slice(0, 10), regions[i % 4], (i % 50) + 0.5, i % 7]);
const data = normalizeData({ name: 'sales.csv', columns: [{ name: 'Date', type: 'date' }, { name: 'Region', type: 'text' }, { name: 'Revenue', type: 'number' }, { name: 'Units', type: 'number' }], rows }).data;
const spec = normalizeSpec({
    title: 'Sales', kpis: [{ label: 'Revenue', agg: 'sum', column: 'Revenue', unit: '$' }, { label: 'Orders', agg: 'count' }],
    charts: [
        { type: 'line', title: 'By month', x: 'Date', y: 'Revenue', agg: 'sum' }, { type: 'area', title: 'Units by week', x: 'Date', y: 'Units', agg: 'sum', bucket: 'week' },
        { type: 'bar', title: 'By region', x: 'Region', y: 'Revenue', agg: 'sum' }, { type: 'pie', title: 'Share', x: 'Region', agg: 'count' },
        { type: 'table', title: 'Rows', columns: ['Date', 'Region', 'Revenue'], sortBy: 'Revenue', limit: 10 },
    ],
}, data.columns).spec;

real('the dashboard draws in Chrome with no errors, no outside requests, phone width, and prints', async () => {
    const browser = await pp.launch({ executablePath: CHROME, headless: true, args: LAUNCH_ARGS });
    try {
        const page = await browser.newPage();
        const errors = [], outside = [];
        page.on('pageerror', (e) => errors.push(e.message));
        page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
        page.on('request', (r) => { if (!r.url().startsWith(CHECK_ORIGIN) && !r.url().startsWith('data:')) outside.push(r.url()); });
        await serveFromMemory(page, { 'index.html': renderDashHtml(spec, data) });
        await page.setViewport({ width: 390, height: 844 });
        await page.goto(`${CHECK_ORIGIN}/index.html`, { waitUntil: 'load', timeout: 30000 });
        const got = await page.evaluate(() => ({
            kpis: [...document.querySelectorAll('.kpi .v')].map((e) => e.textContent),
            svgs: document.querySelectorAll('#charts svg.chart').length,
            tableRows: document.querySelectorAll('#charts table tbody tr').length,
            bold: document.querySelectorAll('#charts b').length,
            southLabel: [...document.querySelectorAll('svg text')].some((t) => t.textContent.includes('<b>South</b>')),
            overflow: document.documentElement.scrollWidth > window.innerWidth,
        }));
        assert.deepEqual(errors, []);
        assert.deepEqual(outside, []);
        assert.deepEqual(got.kpis, ['$75k', '3,000']);
        assert.equal(got.svgs, 4);
        assert.equal(got.tableRows, 10);
        assert.equal(got.bold, 0, 'a cell is text, never markup');
        assert.equal(got.southLabel, true);
        assert.equal(got.overflow, false);
        const pdf = await page.pdf({ format: 'A4', printBackground: true });
        assert.ok(pdf.length > 5000 && Buffer.from(pdf).subarray(0, 5).toString() === '%PDF-');
    } finally {
        await browser.close();
    }
});
